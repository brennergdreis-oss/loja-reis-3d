import { rpc } from '../../_lib/whatsapp'
import { runBotJob } from '../../_lib/bot'
import type { Env } from '../../_lib/supa'

// GET /api/whatsapp/webhook — verificação do webhook pela Meta (hub.challenge).
export const onRequestGet: PagesFunction<Env> = async ({ env, request }) => {
  const q = new URL(request.url).searchParams
  if (q.get('hub.mode') !== 'subscribe') return new Response('ok')
  const valid = await rpc<boolean>(env, 'wa_webhook_verify', { p_token: q.get('hub.verify_token') ?? '' }).catch(() => false)
  return valid ? new Response(q.get('hub.challenge') ?? '') : new Response('Token inválido', { status: 403 })
}

// POST /api/whatsapp/webhook — mensagens e status enviados pela Meta.
// A assinatura (X-Hub-Signature-256) é conferida no banco, com o app secret guardado lá.
export const onRequestPost: PagesFunction<Env> = async ({ env, request, waitUntil }) => {
  const body = await request.text()
  const signature = request.headers.get('X-Hub-Signature-256') ?? ''
  let res: { jobs: { job: string }[] }
  try {
    res = await rpc(env, 'wa_ingest', { p_body: body, p_signature: signature })
  } catch (e) {
    const status = (e as { status?: number }).status === 403 ? 403 : 500
    return new Response(status === 403 ? 'Assinatura inválida' : 'Erro', { status })
  }
  // status de entrega/leitura dos avisos automáticos
  if (body.includes('"statuses"')) waitUntil(rpc(env, 'wa_notify_statuses', { p_body: body, p_signature: signature }).catch(err => console.error('avisos', err)))
  for (const j of res.jobs ?? []) waitUntil(runBotJob(env, j.job).catch(err => console.error('robô', err)))
  return new Response('ok')
}
