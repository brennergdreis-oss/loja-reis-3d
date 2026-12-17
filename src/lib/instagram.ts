import { supabase } from './supabase'

/** Chama as funções do servidor (Cloudflare) enviando o login do administrador. */
export async function igCall<T = Record<string, unknown>>(path: 'sync' | 'publish', body: unknown = {}): Promise<T> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Faça login novamente.')
  let r: Response
  try {
    r = await fetch(`/api/instagram/${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  } catch { throw new Error('Sem conexão com o servidor.') }
  const out = await r.json().catch(() => ({ ok: false, error: 'Função do Instagram indisponível (só funciona no site publicado).' }))
  if (!r.ok || !out.ok) throw new Error(out.error || 'Erro na integração com o Instagram.')
  return out as T
}

export interface IgStatus { username: string | null; token_expires_at: string | null; last_sync_at: string | null; last_error: string | null; connected: boolean }

export async function igStatus(): Promise<IgStatus> {
  const { data, error } = await supabase.from('instagram_settings').select('access_token, username, token_expires_at, last_sync_at, last_error').eq('id', 1).single()
  if (error) throw error
  return { username: data.username, token_expires_at: data.token_expires_at, last_sync_at: data.last_sync_at, last_error: data.last_error, connected: !!data.access_token }
}

/** Sincroniza em segundo plano se a última vez foi há mais de 6 horas. */
export async function igAutoSync() {
  try {
    const s = await igStatus()
    if (!s.connected) return
    if (s.last_sync_at && Date.now() - new Date(s.last_sync_at).getTime() < 6 * 3600_000) return
    await igCall('sync')
  } catch { /* silencioso */ }
}
