// Acesso ao Supabase em nome do administrador logado (o RLS do banco faz a autorização).
export interface Env { SUPABASE_URL?: string; SUPABASE_KEY?: string }
export const SUPA_URL = 'https://oaiziymxtlywkrgchjku.supabase.co'
export const SUPA_KEY = 'sb_publishable_flP93fs5k2rSgTn3eeSplQ_4kqFOUtK'
export const GRAPH_IG = 'https://graph.instagram.com'
export const GRAPH_FB = 'https://graph.facebook.com/v23.0'

export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } })
}

export function adminClient(env: Env, request: Request) {
  const base = env.SUPABASE_URL || SUPA_URL
  const key = env.SUPABASE_KEY || SUPA_KEY
  const auth = request.headers.get('Authorization') ?? ''
  if (!auth.startsWith('Bearer ')) throw new HttpError(401, 'Faça login no Gestor.')
  const headers = { apikey: key, Authorization: auth, 'Content-Type': 'application/json' }
  async function req(path: string, init: RequestInit = {}) {
    const r = await fetch(`${base}/rest/v1/${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } })
    const text = await r.text()
    if (!r.ok) throw new HttpError(r.status === 401 ? 401 : 500, `Banco: ${text.slice(0, 200)}`)
    return text ? JSON.parse(text) : null
  }
  /** Baixa um arquivo do Storage com o login do administrador (vale para bucket privado). */
  async function download(bucket: string, path: string): Promise<Blob> {
    const r = await fetch(`${base}/storage/v1/object/authenticated/${bucket}/${path}`, { headers: { apikey: key, Authorization: auth } })
    if (!r.ok) throw new HttpError(r.status === 401 ? 401 : 400, 'Não consegui ler o arquivo enviado. Tente de novo.')
    return r.blob()
  }
  /** Guarda um arquivo no Storage com o login do administrador. Se já existir nesse caminho, mantém o que está lá. */
  async function upload(bucket: string, path: string, file: ArrayBuffer, type: string) {
    const r = await fetch(`${base}/storage/v1/object/${bucket}/${path}`, { method: 'POST', headers: { apikey: key, Authorization: auth, 'Content-Type': type }, body: file })
    if (r.ok) return
    const text = await r.text()
    if (r.status === 409 || /"409"|Duplicate/.test(text)) return
    throw new HttpError(r.status === 401 ? 401 : 500, `Não consegui guardar o arquivo: ${text.slice(0, 200)}`)
  }
  return { base, req, download, upload }
}

export class HttpError extends Error { constructor(public status: number, msg: string) { super(msg) } }

export async function graph(base: string, path: string, params: Record<string, string>, method: 'GET' | 'POST' = 'GET') {
  const qs = new URLSearchParams(params).toString()
  const r = await fetch(`${base}/${path}${method === 'GET' ? `?${qs}` : ''}`, method === 'POST'
    ? { method, body: new URLSearchParams(params), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } } : {})
  const data = await r.json() as Record<string, unknown> & { error?: { message?: string } }
  if (!r.ok || data.error) throw new HttpError(502, `Instagram: ${data.error?.message ?? r.status}`)
  return data
}

export interface IgSettings { access_token: string | null; ig_user_id: string | null; username: string | null; token_expires_at: string | null }

/**
 * Conexão com o Instagram. Aceita os dois tipos de token da Meta:
 *  - "IG..."  (API do Instagram com login do Instagram) -> graph.instagram.com/me
 *  - "EAA..." (login do Facebook / usuário do sistema)  -> graph.facebook.com/{ig_user_id}
 */
export interface IgConn { token: string; base: string; igId: string; kind: 'instagram' | 'facebook' }

export async function getConn(db: ReturnType<typeof adminClient>): Promise<IgConn & { settings: IgSettings }> {
  const rows = await db.req('instagram_settings?id=eq.1&select=access_token,ig_user_id,username,token_expires_at') as IgSettings[]
  const s = rows[0]
  if (!s) throw new HttpError(403, 'Acesso negado. Entre como administrador.')
  if (!s.access_token) throw new HttpError(400, 'Instagram não conectado. Cole o token em Configurações.')
  const token = s.access_token
  if (token.startsWith('EAA')) {
    let igId = s.ig_user_id || ''
    if (!igId) {
      const acc = await graph(GRAPH_FB, 'me/accounts', { fields: 'instagram_business_account', access_token: token })
      const found = ((acc.data as { instagram_business_account?: { id: string } }[]) ?? []).find(a => a.instagram_business_account)
      igId = found?.instagram_business_account?.id ?? ''
      if (!igId) throw new HttpError(400, 'Não encontrei a conta do Instagram ligada a este token. Informe o ID da conta do Instagram em Configurações.')
    }
    return { token, base: GRAPH_FB, igId, kind: 'facebook', settings: s }
  }
  // Token do login do Instagram: renova se faltar menos de 15 dias
  const exp = s.token_expires_at ? new Date(s.token_expires_at).getTime() : 0
  let tok = token
  if (!exp || exp - Date.now() < 15 * 86400_000) {
    try {
      const r = await graph(GRAPH_IG, 'refresh_access_token', { grant_type: 'ig_refresh_token', access_token: tok })
      tok = String(r.access_token)
      const expires = new Date(Date.now() + Number(r.expires_in ?? 5184000) * 1000).toISOString()
      await db.req('instagram_settings?id=eq.1', { method: 'PATCH', body: JSON.stringify({ access_token: tok, token_expires_at: expires }) })
    } catch { /* token recém-criado: segue com o atual */ }
  }
  return { token: tok, base: GRAPH_IG, igId: 'me', kind: 'instagram', settings: s }
}
