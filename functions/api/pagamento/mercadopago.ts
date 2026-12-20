import { rpc } from '../../_lib/whatsapp'
import type { Env } from '../../_lib/supa'

// Aviso de pagamento do Mercado Pago (webhook e IPN).
// Só o número do pagamento é usado: o banco consulta o Mercado Pago com o token da loja,
// confere o pedido e o valor e só então registra o pagamento (mp_webhook).
function paymentId(url: URL, body: Record<string, unknown> | null): string | null {
  const q = url.searchParams
  const type = q.get('type') ?? q.get('topic') ?? (body?.type as string | undefined) ?? (body?.topic as string | undefined) ?? ''
  if (type && type !== 'payment') return null
  const data = body?.data as { id?: unknown } | undefined
  const id = q.get('data.id') ?? (data?.id != null ? String(data.id) : null) ?? q.get('id') ?? (typeof body?.resource === 'string' ? body.resource.split('/').pop() ?? null : null)
  return id && /^\d{1,20}$/.test(id) ? id : null
}

async function handle(env: Env, request: Request) {
  const url = new URL(request.url)
  let body: Record<string, unknown> | null = null
  if (request.method === 'POST') { try { body = await request.json() } catch { body = null } }
  const id = paymentId(url, body)
  if (!id) return new Response('ok')
  try {
    const r = await rpc<{ ok: boolean; error?: string }>(env, 'mp_webhook', { p_payment_id: id })
    if (!r?.ok && r?.error === 'falha') return new Response('erro', { status: 500 }) // o Mercado Pago tenta de novo
  } catch (e) {
    console.error('mercadopago', e)
    return new Response('erro', { status: 500 }) // o Mercado Pago tenta de novo
  }
  return new Response('ok')
}

export const onRequestPost: PagesFunction<Env> = ({ env, request }) => handle(env, request)
export const onRequestGet: PagesFunction<Env> = ({ env, request }) => handle(env, request)
