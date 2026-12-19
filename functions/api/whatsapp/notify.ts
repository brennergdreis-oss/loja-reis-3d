import { adminClient, json, HttpError, type Env } from '../../_lib/supa'
import { sendText } from '../../_lib/whatsapp'
import { fetchTemplateStatus, renderText, sendTemplate, templateFor } from '../../_lib/notify'

interface Item { ids: string[]; kind: string; to: string; conversation_id: string | null; window_open: boolean; params: string[] }
interface Claim { items: Item[]; reason?: string; templates?: Record<string, string>; templates_checked_at?: string | null }

// POST /api/whatsapp/notify — envia os avisos automáticos que estão na fila (pedido do cliente e lembrete de filamento).
// O Gestor chama logo depois de mudar um pedido ou o estoque. Dentro da janela de 24h vai como texto;
// fora dela, como modelo aprovado pela Meta.
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  try {
    const db = adminClient(env, request)
    const claim = await db.req('rpc/wa_notify_claim', { method: 'POST', body: '{}' }) as Claim
    if (!claim.items.length) return json({ ok: true, sent: 0, failed: 0, reason: claim.reason })
    const rows = await db.req('whatsapp_settings?id=eq.1&select=access_token,phone_number_id,waba_id') as { access_token: string; phone_number_id: string; waba_id: string | null }[]
    const s = rows[0]
    if (!s) throw new HttpError(403, 'Acesso negado. Entre como administrador.')

    let templates = claim.templates ?? {}
    // modelo ainda não aprovado na última leitura: confere de novo na Meta (no máximo a cada 5 min)
    const needsTemplate = claim.items.some(i => !i.window_open && templates[templateFor(i.kind)] !== 'APPROVED')
    const stale = !claim.templates_checked_at || Date.now() - Date.parse(claim.templates_checked_at) > 5 * 60_000
    if (needsTemplate && stale && s.waba_id) {
      try {
        templates = await fetchTemplateStatus(s.access_token, s.waba_id)
        await db.req('whatsapp_settings?id=eq.1', { method: 'PATCH', body: JSON.stringify({ templates, templates_checked_at: new Date().toISOString() }) })
      } catch { /* segue com o que já sabia */ }
    }

    let sent = 0, failed = 0
    for (const it of claim.items) {
      const name = templateFor(it.kind)
      const text = renderText(name, it.params)
      let wamid: string | null = null, error: string | null = null
      const via = it.window_open ? 'texto' : 'modelo'
      try {
        if (it.window_open) wamid = await sendText(s.access_token, s.phone_number_id, it.to, text)
        else if (templates[name] === 'APPROVED') wamid = await sendTemplate(s.access_token, s.phone_number_id, it.to, name, it.params)
        else error = templates[name]
          ? `Modelo "${name}" ainda não aprovado pela Meta (${templates[name]}).`
          : `Modelo "${name}" não existe na Meta. Crie em Atendimento > Configurar > Avisos automáticos.`
      } catch (e) { error = (e as Error).message.slice(0, 300) }
      await db.req('rpc/wa_notify_done', { method: 'POST', body: JSON.stringify({ p_ids: it.ids, p_text: text, p_via: via, p_wa_message_id: wamid, p_error: error }) })
      if (error) failed++; else sent++
    }
    return json({ ok: true, sent, failed })
  } catch (e) {
    const err = e as HttpError
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
