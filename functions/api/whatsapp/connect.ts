import Anthropic from '@anthropic-ai/sdk'
import { adminClient, json, HttpError, type Env } from '../../_lib/supa'
import { waGraph } from '../../_lib/whatsapp'

interface S { access_token: string | null; phone_number_id: string | null; waba_id: string | null; app_id: string | null; app_secret: string | null
  verify_token: string; register_pin: string | null; anthropic_api_key: string | null; ai_model: string }

// POST /api/whatsapp/connect — confere tudo e liga as peças na Meta:
// número (nome/telefone), registro do número na Cloud API, app inscrito na conta do WhatsApp,
// webhook do app apontando para este site, e a chave da API do Claude.
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  let db: ReturnType<typeof adminClient> | null = null
  const steps: { step: string; ok: boolean; detail?: string }[] = []
  async function step(name: string, fn: () => Promise<string | void>) {
    try { const d = await fn(); steps.push({ step: name, ok: true, detail: d || undefined }) }
    catch (e) { steps.push({ step: name, ok: false, detail: (e as Error).message }) }
  }
  try {
    db = adminClient(env, request)
    const rows = await db.req('whatsapp_settings?id=eq.1&select=*') as S[]
    const s = rows[0]
    if (!s) throw new HttpError(403, 'Acesso negado. Entre como administrador.')
    if (!s.access_token || !s.phone_number_id || !s.waba_id) throw new HttpError(400, 'Preencha o token, o ID do número e o ID da conta do WhatsApp.')
    const token = s.access_token
    const patch: Record<string, unknown> = { last_error: null }

    await step('Número', async () => {
      const n = await waGraph(token, `${s.phone_number_id}?fields=display_phone_number,verified_name,code_verification_status,quality_rating`)
      patch.display_phone = n.display_phone_number ?? null
      patch.verified_name = n.verified_name ?? null
      return `${n.display_phone_number} (${n.verified_name})`
    })
    await step('Registro do número', async () => {
      let pin = s.register_pin
      if (!pin || !/^\d{6}$/.test(pin)) { pin = String(Math.floor(100000 + Math.random() * 900000)); patch.register_pin = pin }
      try { await waGraph(token, `${s.phone_number_id}/register`, 'POST', { messaging_product: 'whatsapp', pin }) }
      catch (e) { if (!/already registered|já está registrado/i.test((e as Error).message)) throw e }
      return 'registrado na Cloud API'
    })
    await step('App inscrito na conta do WhatsApp', async () => { await waGraph(token, `${s.waba_id}/subscribed_apps`, 'POST'); return 'ok' })
    const callback = `${new URL(request.url).origin}/api/whatsapp/webhook`
    if (s.app_id && s.app_secret) {
      await step('Webhook', async () => {
        const r = await fetch(`https://graph.facebook.com/v23.0/${s.app_id}/subscriptions`, {
          method: 'POST',
          body: new URLSearchParams({ object: 'whatsapp_business_account', callback_url: callback, verify_token: s.verify_token, fields: 'messages', access_token: `${s.app_id}|${s.app_secret}` }),
        })
        const d = await r.json() as { success?: boolean; error?: { message?: string } }
        if (!r.ok || d.error) throw new Error(`Meta: ${d.error?.message ?? r.status}`)
        return callback
      })
    } else {
      steps.push({ step: 'Webhook', ok: false, detail: 'Preencha o ID do app e a chave secreta do app.' })
    }
    if (s.anthropic_api_key) {
      await step('IA (Claude)', async () => {
        const client = new Anthropic({ apiKey: s.anthropic_api_key!, maxRetries: 0, timeout: 20_000 })
        await client.messages.create({ model: s.ai_model || 'claude-haiku-5-5', max_tokens: 50, output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'Responda apenas: ok' }] })
        return s.ai_model
      })
    } else {
      steps.push({ step: 'IA (Claude)', ok: false, detail: 'Cole a chave da API do Claude.' })
    }
    const failed = steps.filter(x => !x.ok)
    if (failed.length) patch.last_error = failed.map(f => `${f.step}: ${f.detail}`).join(' | ').slice(0, 500)
    await db.req('whatsapp_settings?id=eq.1', { method: 'PATCH', body: JSON.stringify(patch) })
    return json({ ok: failed.length === 0, steps, callback })
  } catch (e) {
    const err = e as HttpError
    return json({ ok: false, error: err.message, steps }, err.status ?? 500)
  }
}
