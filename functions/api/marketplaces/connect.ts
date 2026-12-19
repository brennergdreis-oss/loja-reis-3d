import { adminClient, json, HttpError, type Env } from '../../_lib/supa'
import { exchangeCode, saveMkt, type Mkt } from '../../_lib/marketplaces'

// POST /api/marketplaces/connect { state, code, shop_id? } — volta da autorização: troca o código pelo token.
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  try {
    const db = adminClient(env, request)
    const { state, code, shop_id } = await request.json() as { state?: string; code?: string; shop_id?: string }
    if (!state || !code) throw new HttpError(400, 'A plataforma não devolveu o código de autorização.')
    const rows = await db.req(`marketplaces?oauth_state=eq.${encodeURIComponent(state)}&select=*`) as Mkt[]
    const m = rows[0]
    if (!m) throw new HttpError(400, 'Autorização expirada ou de outra sessão. Clique em Conectar conta de novo.')
    const t = await exchangeCode(m, code, shop_id)
    await saveMkt(db, m.id, { access_token: t.access_token, refresh_token: t.refresh_token ?? null, token_expires_at: t.expires_at ?? null,
      seller_id: t.seller_id ?? null, seller_name: t.seller_name ?? null, connected_at: new Date().toISOString(), oauth_state: null, last_error: null })
    return json({ ok: true, id: m.id, name: m.name, seller: t.seller_name })
  } catch (e) {
    const err = e as HttpError
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
