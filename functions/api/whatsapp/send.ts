import { adminClient, json, HttpError, type Env } from '../../_lib/supa'
import { sendImage, sendText } from '../../_lib/whatsapp'

interface Conv { id: string; wa_id: string; last_customer_at: string | null; stage: string }

// POST /api/whatsapp/send { conversation_id, text?, media_path? } — o Brenner responde pelo Gestor (assume a conversa).
// media_path = foto JPG já guardada no bucket privado "atendimento", na pasta da conversa; o texto vira a legenda.
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  try {
    const db = adminClient(env, request)
    const body = await request.json() as { conversation_id?: string; text?: string; media_path?: string }
    const text = (body.text ?? '').trim()
    const photo = body.media_path ?? ''
    if (!body.conversation_id || (!text && !photo)) throw new HttpError(400, 'Escreva a mensagem ou escolha uma foto.')
    if (photo && !(photo.startsWith(`${body.conversation_id}/`) && /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg$/.test(photo))) throw new HttpError(400, 'Foto inválida.')
    if (photo && text.length > 1024) throw new HttpError(400, 'A legenda da foto passa de 1024 letras.')
    const rows = await db.req('whatsapp_settings?id=eq.1&select=access_token,phone_number_id') as { access_token: string | null; phone_number_id: string | null }[]
    const s = rows[0]
    if (!s) throw new HttpError(403, 'Acesso negado. Entre como administrador.')
    if (!s.access_token || !s.phone_number_id) throw new HttpError(400, 'WhatsApp não conectado. Configure em Atendimento > Configurar.')
    const convs = await db.req(`wa_conversations?id=eq.${encodeURIComponent(body.conversation_id)}&select=id,wa_id,last_customer_at,stage`) as Conv[]
    const c = convs[0]
    if (!c) throw new HttpError(404, 'Conversa não encontrada.')
    if (!c.last_customer_at || Date.now() - new Date(c.last_customer_at).getTime() > 24 * 3600_000) {
      throw new HttpError(400, 'Passaram mais de 24h desde a última mensagem do cliente. Pela regra do WhatsApp, só dá para responder quando ele mandar mensagem de novo.')
    }
    const wamid = photo
      ? await sendImage(s.access_token, s.phone_number_id, c.wa_id, await db.download('atendimento', photo), text)
      : await sendText(s.access_token, s.phone_number_id, c.wa_id, text)
    const saved = photo ? `[foto] ${text}`.trim() : text // mesmo formato das fotos recebidas; o robô também lê
    await db.req('wa_messages', { method: 'POST', body: JSON.stringify({ conversation_id: c.id, direction: 'out', author: 'humano', wa_message_id: wamid, body: saved, status: 'enviada', ...(photo ? { type: 'image', media_path: photo } : {}) }) })
    await db.req(`wa_conversations?id=eq.${c.id}`, { method: 'PATCH', body: JSON.stringify({
      mode: 'humano', needs_human: false, unread: 0, last_message_at: new Date().toISOString(), last_preview: `Você: ${saved}`.slice(0, 140),
      ...(c.stage === 'novo' ? { stage: 'em_atendimento' } : {}) }) })
    return json({ ok: true })
  } catch (e) {
    const err = e as HttpError
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
