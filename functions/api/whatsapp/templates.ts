import { adminClient, json, HttpError, type Env } from '../../_lib/supa'
import { createMissingTemplates, fetchTemplateStatus } from '../../_lib/notify'

// POST /api/whatsapp/templates { create?: boolean, only?: string } — lê a situação dos modelos dos avisos na Meta
// e, com create, envia para aprovação os que ainda não existem.
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  try {
    const db = adminClient(env, request)
    const body = await request.json().catch(() => ({})) as { create?: boolean; only?: string }
    const rows = await db.req('whatsapp_settings?id=eq.1&select=access_token,waba_id') as { access_token: string | null; waba_id: string | null }[]
    const s = rows[0]
    if (!s) throw new HttpError(403, 'Acesso negado. Entre como administrador.')
    if (!s.access_token || !s.waba_id) throw new HttpError(400, 'WhatsApp não conectado. Preencha o token e o ID da conta do WhatsApp.')
    let templates = await fetchTemplateStatus(s.access_token, s.waba_id)
    let created: string[] = [], errors: string[] = []
    if (body.create) {
      ({ created, errors } = await createMissingTemplates(s.access_token, s.waba_id, templates, body.only))
      if (created.length) templates = await fetchTemplateStatus(s.access_token, s.waba_id)
    }
    await db.req('whatsapp_settings?id=eq.1', { method: 'PATCH', body: JSON.stringify({ templates, templates_checked_at: new Date().toISOString() }) })
    return json({ ok: errors.length === 0, templates, created, errors, error: errors.length ? errors.join(' | ') : undefined })
  } catch (e) {
    const err = e as HttpError
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
