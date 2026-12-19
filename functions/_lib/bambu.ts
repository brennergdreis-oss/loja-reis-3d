// Nuvem da Bambu Lab (conta usada pela P2S e pela A1 Mini).
// A Bambu não tem API pública oficial: estes são os mesmos endereços usados pelo Bambu Studio/Handy
// e pela integração do Home Assistant. Usamos pouco (no máximo 1 sincronização a cada 15 min).
import { HttpError } from './supa'

const API = 'https://api.bambulab.com'
const SITE = 'https://bambulab.com'

function headers(token?: string): Record<string, string> {
  const h: Record<string, string> = {
    'User-Agent': 'loja-reis-3d/1.0',
    'X-BBL-Client-Name': 'loja-reis-3d',
    'X-BBL-Client-Type': 'homeautomation',
    'X-BBL-Client-Version': '01.00.00.00',
    'X-BBL-Language': 'pt-BR',
    accept: 'application/json',
    'Content-Type': 'application/json',
  }
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

async function call(url: string, init: RequestInit & { token?: string; extraHeaders?: Record<string, string> } = {}) {
  const r = await fetch(url, { ...init, headers: { ...headers(init.token), ...(init.extraHeaders ?? {}) } })
  const text = await r.text()
  if ((r.status === 403 || r.status === 429) && /cloudflare/i.test(text)) {
    throw new HttpError(502, 'A Bambu bloqueou a conexão vinda do servidor da loja. Tente de novo mais tarde.')
  }
  let data: Record<string, unknown> = {}
  try { data = text ? JSON.parse(text) : {} } catch { /* resposta não-JSON */ }
  return { r, data, text }
}

export type LoginResult = { token: string } | { need: 'code' } | { need: 'tfa'; tfaKey: string }

/** Passo 1: e-mail + senha. A Bambu costuma pedir o código enviado por e-mail. */
export async function bambuLogin(email: string, password: string): Promise<LoginResult> {
  const { r, data, text } = await call(`${API}/v1/user-service/user/login`, { method: 'POST', body: JSON.stringify({ account: email, password, apiError: '' }) })
  if (r.status === 400) throw new HttpError(400, /incorrect password/i.test(text) ? 'E-mail ou senha da Bambu incorretos.' : `A Bambu recusou o login (${r.status}).`)
  if (!r.ok) throw new HttpError(502, `A Bambu recusou o login (${r.status}).`)
  if (typeof data.accessToken === 'string' && data.accessToken) return { token: data.accessToken }
  if (data.loginType === 'verifyCode') {
    await call(`${API}/v1/user-service/user/sendemail/code`, { method: 'POST', body: JSON.stringify({ email, type: 'codeLogin' }) })
    return { need: 'code' }
  }
  if (data.loginType === 'tfa' && typeof data.tfaKey === 'string') return { need: 'tfa', tfaKey: data.tfaKey }
  throw new HttpError(502, 'Resposta de login da Bambu não reconhecida.')
}

/** Passo 2: código de 6 dígitos (do e-mail ou do app autenticador). */
export async function bambuCode(email: string, code: string, tfaKey?: string): Promise<string> {
  if (tfaKey) {
    const csrf = await fetch(`${SITE}/api/csrf`, { headers: headers() })
    const m = /bbl_csrf_token=([^;]+)/.exec(csrf.headers.get('set-cookie') ?? '')
    if (!m) throw new HttpError(502, 'Não consegui iniciar a verificação em duas etapas da Bambu.')
    const res = await fetch(`${SITE}/api/sign-in/tfa`, { method: 'POST', body: JSON.stringify({ tfaKey, tfaCode: code }),
      headers: { ...headers(), 'x-bbl-csrf-token': m[1], Cookie: `bbl_csrf_token=${m[1]}` } })
    const tok = /(?:^|[,;\s])token=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')
    if (!res.ok || !tok) throw new HttpError(400, 'Código incorreto ou vencido.')
    return tok[1]
  }
  const { r, data } = await call(`${API}/v1/user-service/user/login`, { method: 'POST', body: JSON.stringify({ account: email, code }) })
  if (r.status === 400) {
    if (data.code === 1) throw new HttpError(400, 'O código venceu. Clique em "Conectar" de novo para receber outro.')
    throw new HttpError(400, 'Código incorreto.')
  }
  if (!r.ok || typeof data.accessToken !== 'string') throw new HttpError(502, `A Bambu recusou o código (${r.status}).`)
  return data.accessToken
}

export interface BambuTask {
  id: number | string; title?: string; designTitle?: string; status: number; startTime?: string; endTime?: string
  weight?: number; costTime?: number; deviceId?: string; deviceName?: string; deviceModel?: string; cover?: string
  amsDetailMapping?: { ams?: number; sourceColor?: string; targetColor?: string; filamentType?: string; targetFilamentType?: string; weight?: number }[]
}

/** Últimas impressões da conta (todas as impressoras), da mais nova para a mais antiga. */
export async function bambuTasks(token: string, stopBefore: number, max = 300): Promise<BambuTask[]> {
  const out: BambuTask[] = []
  let after = ''
  while (out.length < max) {
    const { r, data } = await call(`${API}/v1/user-service/my/tasks?limit=50${after ? `&after=${after}` : ''}`, { token })
    if (r.status === 401 || r.status === 403) throw new HttpError(409, 'A conexão com a conta Bambu expirou. Conecte de novo em Impressoras.')
    if (!r.ok) throw new HttpError(502, `A Bambu não devolveu o histórico (${r.status}).`)
    const hits = (data.hits ?? data.tasks ?? []) as BambuTask[]
    if (!hits.length) break
    out.push(...hits)
    const last = hits[hits.length - 1]
    const lastTime = Date.parse(last.endTime || last.startTime || '')
    if (hits.length < 50 || (lastTime && lastTime < stopBefore)) break
    after = String(last.id)
  }
  return out
}

const STATUS: Record<number, string> = { 2: 'concluida', 3: 'falhou', 4: 'imprimindo' }

/** Converte para o formato de ingest_print_jobs. Falha: gasto proporcional ao tempo impresso. */
export function toJob(t: BambuTask) {
  const status = STATUS[t.status] ?? 'outro'
  const planned = Number(t.weight ?? 0)
  let used = status === 'concluida' ? planned : 0
  if (status === 'falhou' && t.startTime && t.endTime && t.costTime) {
    const ran = (Date.parse(t.endTime) - Date.parse(t.startTime)) / 1000
    used = Math.round(planned * Math.max(0, Math.min(1, ran / t.costTime)) * 100) / 100
  }
  const lines = (t.amsDetailMapping ?? []).map((a, i) => ({
    slot: Number.isFinite(a.ams) ? Number(a.ams) * 100 + i : i,
    material: (a.filamentType || a.targetFilamentType || '').trim(),
    color_hex: (a.sourceColor || a.targetColor || '').slice(0, 6).toUpperCase(),
    grams: Number(a.weight ?? 0),
  }))
  if (!lines.length && planned > 0) lines.push({ slot: 0, material: '', color_hex: '', grams: planned })
  return {
    id: `bambu:${t.id}`, source: 'bambu', printer_id: t.deviceId ?? null, printer_name: t.deviceName || t.deviceModel || null,
    title: t.title || t.designTitle || null, status, started_at: t.startTime || null,
    ended_at: status === 'imprimindo' ? null : (t.endTime || null),
    planned_g: planned, used_g: used, cost_seconds: t.costTime ?? null,
    cover: t.cover?.startsWith('https://') ? t.cover : null, lines,
  }
}
