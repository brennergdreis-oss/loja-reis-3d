import type { VoiceClip } from './audio'
import { compressImage } from './images'
import { friendlyError, supabase } from './supabase'

export type WaStage = 'novo' | 'em_atendimento' | 'orcamento' | 'aguardando_pagamento' | 'concluido' | 'perdido'
export type WaSource = 'anuncio' | 'instagram' | 'facebook' | 'site' | 'indicacao' | 'direto' | 'outro'

export interface WaConversation {
  id: string; wa_id: string; profile_name: string | null; customer_id: string | null
  stage: WaStage; source: WaSource; source_detail: string | null
  mode: 'robo' | 'humano'; needs_human: boolean; unread: number
  last_message_at: string; last_customer_at: string | null; last_preview: string | null; notes: string | null
  created_at: string
  customers?: { name: string } | null
}
export interface WaMessage {
  id: string; conversation_id: string; direction: 'in' | 'out'; author: 'cliente' | 'robo' | 'humano'
  type: string; body: string | null; status: string | null; error: string | null; created_at: string; media_path?: string | null
  /** ID do arquivo na Meta (mensagens recebidas); some de lá em poucos dias. */
  media_id?: string | null
}

export const STAGES: { key: WaStage; label: string; cls: string }[] = [
  { key: 'novo', label: 'Novo', cls: 'st-blue' },
  { key: 'em_atendimento', label: 'Em atendimento', cls: 'st-yellow' },
  { key: 'orcamento', label: 'Orçamento enviado', cls: 'st-gray' },
  { key: 'aguardando_pagamento', label: 'Aguardando pagamento', cls: 'st-red' },
  { key: 'concluido', label: 'Concluído', cls: 'st-green' },
  { key: 'perdido', label: 'Perdido', cls: 'st-gray' },
]
export const STAGE_LABEL = Object.fromEntries(STAGES.map(s => [s.key, s.label])) as Record<WaStage, string>

export const SOURCES: Record<WaSource, string> = {
  anuncio: 'Anúncio (Meta)', instagram: 'Instagram', facebook: 'Facebook', site: 'Site', indicacao: 'Indicação', direto: 'Direto', outro: 'Outro',
}

export const convName = (c: WaConversation) => c.customers?.name || c.profile_name || formatWa(c.wa_id)

export function formatWa(wa: string) {
  const d = wa.startsWith('55') ? wa.slice(2) : wa
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`
  return `+${wa}`
}

/** Janela de 24h do WhatsApp: só dá para responder de graça (e sem modelo aprovado) dentro dela. */
export const windowOpen = (c: WaConversation) => !!c.last_customer_at && Date.now() - new Date(c.last_customer_at).getTime() < 24 * 3600_000

export async function waCall<T = Record<string, unknown>>(path: 'send' | 'connect' | 'notify' | 'templates' | 'profile' | 'media', body: unknown = {}): Promise<T> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Faça login novamente.')
  let r: Response
  try {
    r = await fetch(`/api/whatsapp/${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  } catch { throw new Error('Sem conexão com o servidor.') }
  const out = await r.json().catch(() => ({ ok: false, error: 'Função do WhatsApp indisponível (só funciona no site publicado).' }))
  if (!r.ok && !out.steps) throw new Error(out.error || 'Erro na integração com o WhatsApp.')
  if (!out.ok && !out.steps) throw new Error(out.error || 'Erro na integração com o WhatsApp.')
  return out as T
}

// Fotos e áudios da conversa: bucket privado, só o administrador lê (por link temporário)
const CHAT_BUCKET = 'atendimento'
export const CAPTION_MAX = 1024

/** Envia uma foto ao cliente pela conversa. O texto vai como legenda. */
export async function sendPhoto(conversationId: string, file: File, caption: string) {
  let blob: Blob
  try { blob = await compressImage(file) }
  catch { throw new Error(`Não consegui abrir "${file.name}". Use uma foto JPG, PNG ou WebP.`) }
  await sendFile(conversationId, blob, 'jpg', caption)
}

/** Envia ao cliente um áudio gravado no Gestor. */
export const sendVoice = (conversationId: string, clip: VoiceClip) => sendFile(conversationId, clip.blob, clip.ext, '')

async function sendFile(conversationId: string, blob: Blob, ext: string, caption: string) {
  const path = `${conversationId}/${crypto.randomUUID()}.${ext}`
  const up = await supabase.storage.from(CHAT_BUCKET).upload(path, blob, { contentType: blob.type })
  if (up.error) throw new Error(friendlyError(up.error))
  try { await waCall('send', { conversation_id: conversationId, text: caption, media_path: path }) }
  catch (e) { await supabase.storage.from(CHAT_BUCKET).remove([path]); throw e }
}

/** Links temporários (24h) para mostrar as fotos e tocar os áudios na conversa. */
export async function mediaLinks(paths: string[]): Promise<Record<string, string>> {
  const { data } = await supabase.storage.from(CHAT_BUCKET).createSignedUrls(paths, 24 * 3600)
  return Object.fromEntries((data ?? []).filter(x => x.path && x.signedUrl).map(x => [x.path as string, x.signedUrl as string]))
}

export const CONV_SELECT = 'id,wa_id,profile_name,customer_id,stage,source,source_detail,mode,needs_human,unread,last_message_at,last_customer_at,last_preview,notes,created_at,customers(name)'

// ---------------------------------------------------------------------
// Avisos automáticos (cliente: produção/pronto/entrega; Brenner: filamento acabando)
// ---------------------------------------------------------------------
export type NoticeKind = 'pedido_em_producao' | 'pedido_pronto' | 'pedido_saiu_entrega' | 'filamento_acabando' | 'pos_venda'
export type NoticeStatus = 'pendente' | 'enviando' | 'enviada' | 'entregue' | 'lida' | 'falhou' | 'cancelada'
export interface WaNotice {
  id: string; kind: NoticeKind; order_id: string | null; filament_id: string | null; status: NoticeStatus
  to_wa: string | null; body: string | null; via: 'texto' | 'modelo' | null; error: string | null; created_at: string; sent_at: string | null
}
export const NOTICE_KIND: Record<NoticeKind, string> = {
  pedido_em_producao: 'Entrou em produção', pedido_pronto: 'Pedido pronto', pedido_saiu_entrega: 'Saiu para entrega', filamento_acabando: 'Filamento acabando', pos_venda: 'Pós-venda',
}
export const NOTICE_STATUS: Record<NoticeStatus, { label: string; cls: string }> = {
  pendente: { label: 'Na fila', cls: 'st-gray' }, enviando: { label: 'Enviando', cls: 'st-yellow' }, enviada: { label: 'Enviada', cls: 'st-blue' },
  entregue: { label: 'Entregue', cls: 'st-green' }, lida: { label: 'Lida', cls: 'st-green' }, falhou: { label: 'Falhou', cls: 'st-red' },
  cancelada: { label: 'Cancelada', cls: 'st-gray' },
}
export const NOTICE_SELECT = 'id,kind,order_id,filament_id,status,to_wa,body,via,error,created_at,sent_at'

/** Tenta de novo um aviso que falhou. O pós-venda é enviado pelo próprio banco, na hora. */
export async function retryNotice(n: WaNotice): Promise<void> {
  if (n.kind === 'pos_venda' && n.order_id) return sendPosVenda(n.order_id)
  const { error } = await supabase.rpc('wa_notify_retry', { p_id: n.id })
  if (error) throw new Error(friendlyError(error))
  await notifyKick()
}

/** Pergunta ao cliente, agora, se o pedido chegou e veio certo. */
export async function sendPosVenda(orderId: string): Promise<void> {
  const { data, error } = await supabase.rpc('pos_venda_enviar', { p_order: orderId })
  if (error) throw new Error(friendlyError(error))
  const r = data as { ok: boolean; error: string | null }
  if (!r.ok) throw new Error(`Pós-venda não enviado: ${r.error}`)
}

let running: Promise<void> | null = null
/** Envia os avisos que estiverem na fila. Só chama o servidor quando há algo pendente. */
export function notifyKick(): Promise<void> {
  if (running) return running
  running = (async () => {
    try {
      const { count, error } = await supabase.from('wa_notifications').select('id', { count: 'exact', head: true }).eq('status', 'pendente')
      if (error || !count) return
      await waCall('notify')
    } catch { /* fica na fila; a tela de avisos mostra o erro */ }
  })().finally(() => { running = null })
  return running
}
