// Acesso ao Supabase em nome do administrador logado (o RLS do banco faz a autorização).
export interface Env { SUPABASE_URL?: string; SUPABASE_KEY?: string }
export const SUPA_URL = 'https://oaiziymxtlywkrgchjku.supabase.co'
export const SUPA_KEY = 'sb_publishable_flP93fs5k2rSgTn3eeSplQ_4kqFOUtK'
export const GRAPH = 'https://graph.instagram.com'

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
  return { base, req }
}

export class HttpError extends Error { constructor(public status: number, msg: string) { super(msg) } }

export async function graph(path: string, params: Record<string, string>, method: 'GET' | 'POST' = 'GET') {
  const qs = new URLSearchParams(params).toString()
  const r = await fetch(`${GRAPH}/${path}${method === 'GET' ? `?${qs}` : ''}`, method === 'POST'
    ? { method, body: new URLSearchParams(params), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } } : {})
  const data = await r.json() as Record<string, unknown> & { error?: { message?: string } }
  if (!r.ok || data.error) throw new HttpError(502, `Instagram: ${data.error?.message ?? r.status}`)
  return data
}

export interface IgSettings { access_token: string | null; ig_user_id: string | null; username: string | null; token_expires_at: string | null }

/** Lê o token (somente admin consegue) e renova se faltar menos de 15 dias para expirar. */
export async function getToken(db: ReturnType<typeof adminClient>): Promise<IgSettings & { access_token: string }> {
  const rows = await db.req('instagram_settings?id=eq.1&select=access_token,ig_user_id,username,token_expires_at') as IgSettings[]
  const s = rows[0]
  if (!s) throw new HttpError(403, 'Acesso negado. Entre como administrador.')
  if (!s.access_token) throw new HttpError(400, 'Instagram não conectado. Cole o token em Configurações.')
  const exp = s.token_expires_at ? new Date(s.token_expires_at).getTime() : 0
  if (!exp || exp - Date.now() < 15 * 86400_000) {
    try {
      const r = await graph('refresh_access_token', { grant_type: 'ig_refresh_token', access_token: s.access_token })
      s.access_token = String(r.access_token)
      s.token_expires_at = new Date(Date.now() + Number(r.expires_in ?? 5184000) * 1000).toISOString()
      await db.req('instagram_settings?id=eq.1', { method: 'PATCH', body: JSON.stringify({ access_token: s.access_token, token_expires_at: s.token_expires_at }) })
    } catch { /* token de curta duração ou recém-criado: segue com o atual */ }
  }
  return s as IgSettings & { access_token: string }
}
