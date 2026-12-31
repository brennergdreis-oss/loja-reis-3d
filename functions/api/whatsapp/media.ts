import { adminClient, json, HttpError, type Env } from '../../_lib/supa'
import { downloadMedia } from '../../_lib/whatsapp'

interface Msg { id: string; conversation_id: string; type: string; media_id: string | null; media_path: string | null }

// o que o Gestor mostra na conversa: tipo da mensagem -> formatos aceitos
const KINDS: Record<string, { name: string; ext: Record<string, string> }> = {
  audio: { name: 'áudio', ext: { 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr' } },
  image: { name: 'foto', ext: { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } },
}
const MAX_BYTES = 16 * 1024 * 1024 // limite de áudio do WhatsApp (o de foto é menor, 5 MB)

// POST /api/whatsapp/media { message_id } — traz da Meta a foto ou o áudio que o cliente mandou e guarda no
// bucket privado "atendimento". O Gestor chama ao abrir a conversa; depois disso o arquivo não depende mais da Meta.
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  try {
    const db = adminClient(env, request)
    const { message_id } = await request.json() as { message_id?: string }
    if (!message_id) throw new HttpError(400, 'Mensagem não informada.')
    const msgs = await db.req(`wa_messages?id=eq.${encodeURIComponent(message_id)}&select=id,conversation_id,type,media_id,media_path`) as Msg[]
    const m = msgs[0]
    if (!m) throw new HttpError(404, 'Mensagem não encontrada.')
    if (m.media_path) return json({ ok: true, media_path: m.media_path })
    const kind = Object.hasOwn(KINDS, m.type) ? KINDS[m.type] : null
    if (!kind || !m.media_id) throw new HttpError(400, 'Esta mensagem não tem foto nem áudio para baixar.')
    const rows = await db.req('whatsapp_settings?id=eq.1&select=access_token') as { access_token: string | null }[]
    const token = rows[0]?.access_token
    if (!token) throw new HttpError(400, 'WhatsApp não conectado. Configure em Atendimento > Configurar.')

    const { file, mime } = await downloadMedia(token, m.media_id, MAX_BYTES)
    const ext = kind.ext[mime]
    if (!ext) throw new HttpError(400, `Formato de ${kind.name} não reconhecido (${mime || 'sem tipo'}).`)
    const path = `${m.conversation_id}/${m.id}.${ext}`
    await db.upload('atendimento', path, file, mime)
    await db.req(`wa_messages?id=eq.${m.id}`, { method: 'PATCH', body: JSON.stringify({ media_path: path }) })
    return json({ ok: true, media_path: path })
  } catch (e) {
    const err = e as HttpError
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
