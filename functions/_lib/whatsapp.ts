import { SUPA_URL, SUPA_KEY, GRAPH_FB, HttpError, type Env } from './supa'

/** Chama uma função do banco como visitante (as funções do WhatsApp fazem a própria checagem). */
export async function rpc<T>(env: Env, fn: string, args: Record<string, unknown>): Promise<T> {
  const base = env.SUPABASE_URL || SUPA_URL
  const key = env.SUPABASE_KEY || SUPA_KEY
  const r = await fetch(`${base}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  })
  const text = await r.text()
  if (!r.ok) throw new HttpError(r.status === 403 || r.status === 401 ? 403 : 500, `Banco: ${text.slice(0, 200)}`)
  return (text ? JSON.parse(text) : null) as T
}

/** Envia uma mensagem de texto pelo WhatsApp Cloud API. Devolve o id da mensagem (wamid). */
export async function sendText(token: string, phoneNumberId: string, to: string, text: string): Promise<string> {
  const r = await fetch(`${GRAPH_FB}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body: text.slice(0, 4096), preview_url: true } }),
  })
  const data = await r.json() as { messages?: { id: string }[]; error?: { message?: string; error_data?: { details?: string } } }
  if (!r.ok || data.error || !data.messages?.[0]) {
    throw new HttpError(502, `WhatsApp: ${data.error?.error_data?.details ?? data.error?.message ?? r.status}`)
  }
  return data.messages[0].id
}

/** Chamada genérica ao Graph API da Meta com token no cabeçalho. */
export async function waGraph(token: string, path: string, method: 'GET' | 'POST' = 'GET', body?: Record<string, unknown>) {
  const r = await fetch(`${GRAPH_FB}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(method === 'POST' && body ? { body: JSON.stringify(body) } : {}),
  })
  const data = await r.json() as Record<string, unknown> & { error?: { message?: string; error_user_msg?: string } }
  if (!r.ok || data.error) throw new HttpError(502, `Meta: ${data.error?.error_user_msg ?? data.error?.message ?? r.status}`)
  return data
}

/** Envia um documento (ex.: o catálogo em PDF) por link público. Devolve o id da mensagem (wamid). */
export async function sendDocument(token: string, phoneNumberId: string, to: string, link: string, filename: string, caption: string): Promise<string> {
  const r = await fetch(`${GRAPH_FB}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'document', document: { link, filename, caption: caption.slice(0, 1024) } }),
  })
  const data = await r.json() as { messages?: { id: string }[]; error?: { message?: string; error_data?: { details?: string } } }
  if (!r.ok || data.error || !data.messages?.[0]) {
    throw new HttpError(502, `WhatsApp: ${data.error?.error_data?.details ?? data.error?.message ?? r.status}`)
  }
  return data.messages[0].id
}

/** Envia uma foto: sobe o arquivo para a Meta e manda pelo id (a foto não precisa de link público). */
export async function sendImage(token: string, phoneNumberId: string, to: string, photo: Blob, caption: string): Promise<string> {
  const form = new FormData()
  form.append('messaging_product', 'whatsapp')
  form.append('type', 'image/jpeg')
  form.append('file', new Blob([photo], { type: 'image/jpeg' }), 'foto.jpg')
  const up = await fetch(`${GRAPH_FB}/${phoneNumberId}/media`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form })
  const media = await up.json() as { id?: string; error?: { message?: string } }
  if (!up.ok || !media.id) throw new HttpError(502, `WhatsApp (envio da foto): ${media.error?.message ?? up.status}`)
  const r = await fetch(`${GRAPH_FB}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'image', image: { id: media.id, ...(caption ? { caption } : {}) } }),
  })
  const data = await r.json() as { messages?: { id: string }[]; error?: { message?: string; error_data?: { details?: string } } }
  if (!r.ok || data.error || !data.messages?.[0]) {
    throw new HttpError(502, `WhatsApp: ${data.error?.error_data?.details ?? data.error?.message ?? r.status}`)
  }
  return data.messages[0].id
}

/** Baixa um arquivo que o cliente mandou, pelo ID recebido no webhook. */
export async function downloadMedia(token: string, mediaId: string, maxBytes: number): Promise<{ file: ArrayBuffer; mime: string }> {
  const info = await waGraph(token, encodeURIComponent(mediaId)) as { url?: string; mime_type?: string; file_size?: number }
  if (!info.url) throw new HttpError(502, 'A Meta não devolveu o arquivo.')
  if (Number(info.file_size ?? 0) > maxBytes) throw new HttpError(400, 'Arquivo grande demais.')
  // o servidor de arquivos da Meta recusa pedidos sem User-Agent
  const r = await fetch(info.url, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'Mozilla/5.0' } })
  if (!r.ok) throw new HttpError(502, `Meta (baixar arquivo): ${r.status}`)
  return { file: await r.arrayBuffer(), mime: (info.mime_type ?? r.headers.get('Content-Type') ?? '').split(';')[0].trim() }
}
