import { adminClient, json, HttpError, type Env } from '../../_lib/supa'
import { sendText } from '../../_lib/whatsapp'

interface Conv { id: string; wa_id: string; last_customer_at: string | null; stage: string }

// POST /api/whatsapp/send { conversation_id, text } — o Brenner responde pelo Gestor (assume a conversa).
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  try {
    const db = adminClient(env, request)
    const body = await request.json() as { conversation_id?: string; text?: string }
    const text = (body.text ?? '').trim()
    if (!body.conversation_id || !text) throw new HttpError(400, 'Escreva a mensagem.')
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
    const wamid = await sendText(s.access_token, s.phone_number_id, c.wa_id, text)
    await db.req('wa_messages', { method: 'POST', body: JSON.stringify({ conversation_id: c.id, direction: 'out', author: 'humano', wa_message_id: wamid, body: text, status: 'enviada' }) })
    await db.req(`wa_conversations?id=eq.${c.id}`, { method: 'PATCH', body: JSON.stringify({
      mode: 'humano', needs_human: false, unread: 0, last_message_at: new Date().toISOString(), last_preview: `Você: ${text}`.slice(0, 140),
      ...(c.stage === 'novo' ? { stage: 'em_atendimento' } : {}) }) })
    return json({ ok: true })
  } catch (e) {
    const err = e as HttpError
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
