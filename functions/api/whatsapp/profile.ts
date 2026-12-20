import { adminClient, json, getConn, graph, HttpError, GRAPH_FB, type Env } from '../../_lib/supa'
import { waGraph } from '../../_lib/whatsapp'

// POST /api/whatsapp/profile — perfil comercial do número da loja na WhatsApp Cloud API
// (o que o cliente vê ao tocar no nome da loja: recado, descrição, endereço, e-mail, sites, categoria e foto).
//   { action: 'get' }  -> devolve o perfil atual
//   { action: 'save', about, description, address, email, websites, vertical, photo?, photo_from_instagram? }
// photo = imagem em data URL (JPG/PNG). photo_from_instagram = usa a foto do perfil do Instagram conectado.
// Horário de funcionamento e os posts do Facebook/Instagram não fazem parte desta API da Meta.

const FIELDS = 'about,address,description,email,profile_picture_url,websites,vertical'
const VERTICALS = ['OTHER', 'RETAIL', 'APPAREL', 'ENTERTAIN', 'EVENT_PLAN', 'PROF_SERVICES', 'EDU', 'BEAUTY', 'AUTO', 'GROCERY',
  'HOTEL', 'HEALTH', 'NONPROFIT', 'FINANCE', 'GOVT', 'TRAVEL', 'RESTAURANT']

interface S { access_token: string | null; phone_number_id: string | null; app_id: string | null }
interface Body { action?: string; about?: string; description?: string; address?: string; email?: string; websites?: string[]; vertical?: string
  photo?: string; photo_from_instagram?: boolean }

const clip = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max)

/** Sobe a imagem pela Resumable Upload API da Meta e devolve o "handle" usado no perfil. */
async function uploadHandle(token: string, appId: string, bytes: Uint8Array, type: string) {
  const start = await fetch(`${GRAPH_FB}/${appId}/uploads?file_length=${bytes.length}&file_type=${encodeURIComponent(type)}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
  })
  const s = await start.json() as { id?: string; error?: { message?: string } }
  if (!start.ok || !s.id) throw new HttpError(502, `Meta (envio da foto): ${s.error?.message ?? start.status}`)
  const up = await fetch(`${GRAPH_FB}/${s.id}`, { method: 'POST', headers: { Authorization: `OAuth ${token}`, file_offset: '0' }, body: bytes })
  const u = await up.json() as { h?: string; error?: { message?: string } }
  if (!up.ok || !u.h) throw new HttpError(502, `Meta (envio da foto): ${u.error?.message ?? up.status}`)
  return u.h
}

function fromDataUrl(d: string) {
  const m = /^data:(image\/(?:jpeg|png));base64,(.+)$/.exec(d)
  if (!m) throw new HttpError(400, 'A foto precisa ser JPG ou PNG.')
  const bin = atob(m[2])
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  if (bytes.length > 5 * 1024 * 1024) throw new HttpError(400, 'A foto passa de 5 MB.')
  return { bytes, type: m[1] }
}

export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  try {
    const db = adminClient(env, request)
    const rows = await db.req('whatsapp_settings?id=eq.1&select=access_token,phone_number_id,app_id') as S[]
    const s = rows[0]
    if (!s) throw new HttpError(403, 'Acesso negado. Entre como administrador.')
    if (!s.access_token || !s.phone_number_id) throw new HttpError(400, 'Conecte o WhatsApp primeiro (token e ID do número).')
    const token = s.access_token
    const b = await request.json().catch(() => ({})) as Body
    const read = async () => {
      const r = await waGraph(token, `${s.phone_number_id}/whatsapp_business_profile?fields=${FIELDS}`) as { data?: Record<string, unknown>[] }
      return r.data?.[0] ?? {}
    }
    if (b.action !== 'save') return json({ ok: true, profile: await read() })

    const email = clip(b.email, 128)
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'E-mail inválido.')
    const websites = (Array.isArray(b.websites) ? b.websites : []).map(w => clip(w, 256)).filter(Boolean).slice(0, 2)
    for (const w of websites) if (!/^https?:\/\/\S+\.\S+$/.test(w)) throw new HttpError(400, `Site inválido: ${w}. Comece com https://`)
    const body: Record<string, unknown> = {
      messaging_product: 'whatsapp', about: clip(b.about, 139), description: clip(b.description, 512),
      address: clip(b.address, 256), email, websites, vertical: VERTICALS.includes(String(b.vertical)) ? String(b.vertical) : 'OTHER',
    }
    if (!body.about) delete body.about // o recado não pode ficar vazio na Meta

    let photo: { bytes: Uint8Array; type: string } | null = null
    if (b.photo) photo = fromDataUrl(b.photo)
    else if (b.photo_from_instagram) {
      const ig = await getConn(db)
      const p = await graph(ig.base, ig.igId, { fields: 'profile_picture_url', access_token: ig.token })
      const url = String(p.profile_picture_url ?? '')
      if (!url) throw new HttpError(400, 'Não achei a foto do perfil do Instagram.')
      const r = await fetch(url)
      if (!r.ok) throw new HttpError(502, 'Não consegui baixar a foto do Instagram.')
      const type = (r.headers.get('Content-Type') ?? '').includes('png') ? 'image/png' : 'image/jpeg'
      photo = { bytes: new Uint8Array(await r.arrayBuffer()), type }
    }
    if (photo) {
      if (!s.app_id) throw new HttpError(400, 'Preencha o ID do app para trocar a foto.')
      body.profile_picture_handle = await uploadHandle(token, s.app_id, photo.bytes, photo.type)
    }

    await waGraph(token, `${s.phone_number_id}/whatsapp_business_profile`, 'POST', body)
    return json({ ok: true, profile: await read() })
  } catch (e) {
    const err = e as HttpError
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
