import { adminClient, getConn, graph, json, HttpError, type Env } from '../../_lib/supa'

interface Media { id: string; caption?: string; media_type: string; media_url?: string; thumbnail_url?: string; permalink: string; timestamp?: string }

// POST /api/instagram/sync — confere a conta e copia os últimos posts para exibir na loja.
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  let db: ReturnType<typeof adminClient> | null = null
  try {
    db = adminClient(env, request)
    const c = await getConn(db)
    const me = await graph(c.base, c.igId, { fields: c.kind === 'instagram' ? 'user_id,username' : 'id,username', access_token: c.token })
    const media = await graph(c.base, `${c.igId}/media`, { fields: 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp', limit: '12', access_token: c.token })
    const items = ((media.data as Media[]) ?? []).filter(m => m.permalink?.startsWith('https://'))
    const rows = items.map(m => ({ id: m.id, caption: m.caption ?? null, media_type: m.media_type, media_url: m.media_url ?? null,
      thumbnail_url: m.thumbnail_url ?? null, permalink: m.permalink, posted_at: m.timestamp ?? null, synced_at: new Date().toISOString() }))
    if (rows.length) await db.req('instagram_posts?on_conflict=id', { method: 'POST', body: JSON.stringify(rows), headers: { Prefer: 'resolution=merge-duplicates' } })
    const keep = rows.map(r => `"${r.id}"`).join(',')
    await db.req(`instagram_posts?${keep ? `id=not.in.(${keep})` : 'id=not.is.null'}`, { method: 'DELETE' })
    await db.req('instagram_settings?id=eq.1', { method: 'PATCH', body: JSON.stringify({
      ig_user_id: c.kind === 'facebook' ? c.igId : String(me.user_id ?? me.id ?? ''), username: String(me.username ?? ''), last_sync_at: new Date().toISOString(), last_error: null }) })
    return json({ ok: true, username: me.username, posts: rows.length })
  } catch (e) {
    const err = e as HttpError
    if (db && err.status !== 401 && err.status !== 403) {
      try { await db.req('instagram_settings?id=eq.1', { method: 'PATCH', body: JSON.stringify({ last_error: err.message }) }) } catch { /* ignora */ }
    }
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
