import { supabase } from './supabase'
import type { PrinterSettings } from './types'

/** Chama as funções do servidor (Cloudflare) das impressoras com o login do administrador. */
export async function printerCall<T = Record<string, unknown>>(path: 'sync' | 'bambu-login', body: unknown = {}): Promise<T> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Faça login novamente.')
  let r: Response
  try {
    r = await fetch(`/api/impressoras/${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  } catch { throw new Error('Sem conexão com o servidor.') }
  const out = await r.json().catch(() => ({ ok: false, error: 'Função das impressoras indisponível (só funciona no site publicado).' }))
  if (!r.ok || !out.ok) throw new Error(out.error || 'Erro na conexão com as impressoras.')
  return out as T
}

export async function loadPrinterSettings(): Promise<PrinterSettings | null> {
  const { data, error } = await supabase.from('printer_settings')
    .select('id, stock_source, count_from, bambu_email, bambu_connected_at, last_sync_at, last_error, slicer_key_hash, slicer_last_seen').eq('id', 1).maybeSingle()
  if (error) return null
  return data as PrinterSettings | null
}

let running: Promise<unknown> | null = null
/** Sincroniza em segundo plano se a conta Bambu estiver ligada e a última vez foi há mais de 15 minutos. */
export async function printersAutoSync(force = false): Promise<boolean> {
  if (running) { await running; return false }
  const s = await loadPrinterSettings()
  if (!s?.bambu_connected_at) return false
  if (!force && s.last_sync_at && Date.now() - new Date(s.last_sync_at).getTime() < 15 * 60_000) return false
  running = printerCall('sync').catch(() => null)
  try { await running } finally { running = null }
  return true
}
