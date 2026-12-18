import { adminClient, getConn, graph, json, HttpError, type Env } from '../../_lib/supa'

// POST /api/instagram/publish { product_id, caption } — publica a foto do produto no feed do Instagram.
// POST /api/instagram/publish { product_id, kind: 'story', image_path } — publica a imagem vertical (gerada no Gestor) como Story.
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  try {
    const db = adminClient(env, request)
    const body = await request.json() as { product_id?: string; caption?: string; kind?: string; image_path?: string }
    if (!body.product_id) throw new HttpError(400, 'Produto não informado.')
    const isStory = body.kind === 'story'
    if (isStory && !/^stories\/[0-9a-f-]{36}\.jpg$/.test(body.image_path ?? '')) throw new HttpError(400, 'Imagem do Story inválida.')
    const caption = isStory ? '' : (body.caption ?? '').slice(0, 2200)
    const products = await db.req(`products?id=eq.${encodeURIComponent(body.product_id)}&select=id,name,image_path`) as { id: string; image_path: string | null }[]
    const p = products[0]
    if (!p) throw new HttpError(404, 'Produto não encontrado.')
    if (!p.image_path) throw new HttpError(400, 'O Instagram exige uma foto. Adicione uma foto ao produto.')
    const c = await getConn(db)
    const imageUrl = `${db.base}/storage/v1/object/public/product-images/${isStory ? body.image_path : p.image_path}`
    const params: Record<string, string> = isStory
      ? { image_url: imageUrl, media_type: 'STORIES', access_token: c.token }
      : { image_url: imageUrl, caption, access_token: c.token }
    const container = await graph(c.base, `${c.igId}/media`, params, 'POST')
    const creationId = String(container.id)
    for (let i = 0; i < 10; i++) {
      const st = await graph(c.base, creationId, { fields: 'status_code', access_token: c.token })
      if (st.status_code === 'FINISHED') break
      if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new HttpError(502, 'O Instagram não conseguiu processar a imagem.')
      await new Promise(r => setTimeout(r, 1500))
    }
    const pub = await graph(c.base, `${c.igId}/media_publish`, { creation_id: creationId, access_token: c.token }, 'POST')
    const info = await graph(c.base, String(pub.id), { fields: 'permalink', access_token: c.token })
    await db.req('instagram_publications', { method: 'POST', body: JSON.stringify({ product_id: p.id, media_id: String(pub.id), permalink: info.permalink ?? null, caption: isStory ? '[Story]' : caption }) })
    return json({ ok: true, permalink: info.permalink ?? null })
  } catch (e) {
    const err = e as HttpError
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
