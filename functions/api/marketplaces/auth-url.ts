import { adminClient, json, HttpError, type Env } from '../../_lib/supa'
import { authUrl, loadMkt, saveMkt } from '../../_lib/marketplaces'

// POST /api/marketplaces/auth-url { id } — link para entrar na conta da plataforma e autorizar o app.
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  try {
    const db = adminClient(env, request)
    const { id } = await request.json() as { id: string }
    const m = await loadMkt(db, id)
    const state = `${m.slug}.${crypto.randomUUID().replace(/-/g, '')}`
    const url = await authUrl(m, state)
    await saveMkt(db, m.id, { oauth_state: state })
    return json({ ok: true, url })
  } catch (e) {
    const err = e as HttpError
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
