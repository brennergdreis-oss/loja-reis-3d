import { adminClient, json, HttpError, type Env } from '../../_lib/supa'
import { fetchOrders, freshToken, loadMkt, saveMkt } from '../../_lib/marketplaces'

// POST /api/marketplaces/sync { id } — busca os pedidos recentes e grava em Pedidos (regras no banco).
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  let db: ReturnType<typeof adminClient> | null = null
  let id = ''
  try {
    db = adminClient(env, request)
    id = (await request.json() as { id: string }).id
    const m = await freshToken(db, await loadMkt(db, id))
    // desde a última leitura (com 2 dias de folga) ou, na primeira vez, os últimos 14 dias
    const last = m.last_sync_at ? new Date(m.last_sync_at).getTime() - 2 * 86400_000 : 0
    const since = new Date(Math.max(last, Date.now() - 14 * 86400_000))
    const orders = await fetchOrders(m, since)
    const res = await db.req('rpc/marketplace_ingest_orders', { method: 'POST', body: JSON.stringify({ p_marketplace: m.id, p: orders }) })
    return json({ ok: true, lidos: orders.length, ...res })
  } catch (e) {
    const err = e as HttpError
    if (db && id && err.status !== 401 && err.status !== 403) {
      try { await saveMkt(db, id, { last_error: err.message }) } catch { /* ignora */ }
    }
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
