import Anthropic from '@anthropic-ai/sdk'
import { rpc, sendText } from './whatsapp'
import type { Env } from './supa'

interface Product { nome: string; preco: number; disponivel: boolean; categoria: string | null; link: string; descricao: string | null }
interface BotContext {
  skip: boolean
  access_token: string; phone_number_id: string; anthropic_api_key: string; ai_model: string
  bot_instructions: string | null; handoff_message: string
  wa_id: string; profile_name: string | null
  store: { store_name: string; company_name: string; whatsapp: string; instagram: string; tagline: string | null } | null
  pix: { pix_holder: string; pix_bank: string } | null
  catalog: Product[]
  history: { author: 'cliente' | 'robo' | 'humano'; body: string | null; at: string }[]
}
interface BotAnswer { resposta: string; transferir_para_humano: boolean; motivo: string }

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

/** Parte fixa do prompt (loja + catálogo). Fica igual entre mensagens para aproveitar o cache. */
export function buildSystem(ctx: Pick<BotContext, 'store' | 'pix' | 'catalog' | 'bot_instructions'>): string {
  const store = ctx.store
  const catalog = ctx.catalog.map(p =>
    `### ${p.nome}\n- Preço: ${brl(Number(p.preco))}\n- ${p.disponivel ? 'Disponível para encomenda' : 'INDISPONÍVEL no momento'}`
    + `${p.categoria ? `\n- Categoria: ${p.categoria}` : ''}\n- Link: ${p.link}\n${(p.descricao ?? '').trim()}`).join('\n\n')
  return `Você é o atendente virtual da ${store?.company_name ?? 'Reis Impressão 3D'} (loja "${store?.store_name ?? 'Loja Reis 3D'}") no WhatsApp.
A loja faz peças impressas em 3D (PLA) sob encomenda. Site: https://reis3d.com.br · Instagram: @${store?.instagram ?? 'reis.impressao3d'}.
O dono é o Brenner, que faz o atendimento humano.${store?.tagline ? `\nSlogan: ${store.tagline}` : ''}

## Como responder
- Escreva em português do Brasil, com tom simpático e direto, como numa conversa de WhatsApp: mensagens curtas, no máximo uns 3 parágrafos curtos. Pode usar 1 ou 2 emojis.
- Formatação do WhatsApp: *negrito* com um asterisco, sem títulos, sem tabelas, sem markdown de links (cole o link puro).
- Use SOMENTE as informações desta mensagem (catálogo e informações da loja). Nunca invente produto, preço, medida, cor, prazo, frete, desconto ou forma de entrega. Se a informação não estiver aqui, diga que vai confirmar com o Brenner e transfira.
- Ao falar de um produto, diga o preço e mande o link da página dele.
- Pagamento: a loja recebe por PIX${ctx.pix ? ` (titular ${ctx.pix.pix_holder}, ${ctx.pix.pix_bank})` : ''}. Nunca escreva uma chave PIX: quem envia os dados de pagamento é o Brenner.
- Se o cliente mandar foto, áudio ou vídeo, você não consegue ver nem ouvir: peça para ele descrever por texto ou transfira para o Brenner.
- Pedidos personalizados (outra cor, tamanho, nome, peça que não está no catálogo) são possíveis, mas o valor e o prazo quem passa é o Brenner: colete o que o cliente quer e transfira.

## Quando transferir para o Brenner (transferir_para_humano = true)
- O cliente quer fechar a compra, fazer o pedido, pagar ou combinar entrega/retirada.
- Pedido personalizado ou orçamento.
- Pergunta cuja resposta não está nas informações abaixo.
- Reclamação, problema com pedido, ou o cliente pede para falar com uma pessoa.
Ao transferir, a sua "resposta" deve avisar que o Brenner vai continuar o atendimento por aqui, e o "motivo" resume em uma linha o que o cliente quer (produtos, quantidades, cidade), para o Brenner já chegar sabendo.

## Informações da loja (escritas pelo Brenner)
${(ctx.bot_instructions ?? '').trim() || '(nenhuma informação extra cadastrada: prazos, entrega e frete devem ser confirmados com o Brenner)'}

## Catálogo atual
${catalog || '(catálogo vazio)'}`
}

/** Converte o histórico do WhatsApp em mensagens alternadas user/assistant. */
export function buildMessages(history: BotContext['history']): Anthropic.MessageParam[] {
  const out: { role: 'user' | 'assistant'; text: string }[] = []
  for (const h of history) {
    const role = h.author === 'cliente' ? 'user' : 'assistant'
    const text = (h.author === 'humano' ? '[Brenner respondeu] ' : '') + (h.body ?? '').trim()
    if (!text) continue
    const last = out[out.length - 1]
    if (last && last.role === role) last.text += `\n${text}`
    else out.push({ role, text })
  }
  while (out.length && out[0].role !== 'user') out.shift()
  while (out.length && out[out.length - 1].role !== 'user') out.pop()
  return out.map(m => ({ role: m.role, content: m.text }))
}

const ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    resposta: { type: 'string', description: 'Mensagem a enviar ao cliente no WhatsApp' },
    transferir_para_humano: { type: 'boolean' },
    motivo: { type: 'string', description: 'Resumo para o Brenner quando transferir; vazio caso contrário' },
  },
  required: ['resposta', 'transferir_para_humano', 'motivo'],
  additionalProperties: false,
}

export async function askClaude(ctx: BotContext): Promise<BotAnswer> {
  const messages = buildMessages(ctx.history)
  if (!messages.length) return { resposta: '', transferir_para_humano: false, motivo: '' }
  const client = new Anthropic({ apiKey: ctx.anthropic_api_key, maxRetries: 1, timeout: 20_000 })
  const now = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full', timeStyle: 'short' })
  const response = await client.messages.create({
    model: ctx.ai_model || 'claude-haiku-5-5',
    max_tokens: 4000,
    system: [
      { type: 'text', text: buildSystem(ctx), cache_control: { type: 'ephemeral' } },
      { type: 'text', text: `Agora: ${now} (horário de Brasília). Nome do cliente no WhatsApp: ${ctx.profile_name || 'não informado'}.` },
    ],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: ANSWER_SCHEMA } },
    messages,
  })
  if (response.stop_reason === 'refusal') {
    return { resposta: ctx.handoff_message, transferir_para_humano: true, motivo: 'O robô não soube responder esta mensagem.' }
  }
  const text = response.content.find(b => b.type === 'text')
  if (!text || text.type !== 'text') throw new Error('Resposta vazia do Claude')
  const parsed = JSON.parse(text.text) as BotAnswer
  if (typeof parsed.resposta !== 'string' || typeof parsed.transferir_para_humano !== 'boolean') throw new Error('Resposta fora do formato')
  return parsed
}

/** Responde uma mensagem do cliente (roda depois que o webhook já devolveu 200 para a Meta). */
export async function runBotJob(env: Env, job: string, delayMs = 3000): Promise<void> {
  // Espera um pouco: se o cliente mandar várias mensagens seguidas, só a última é respondida.
  await new Promise(r => setTimeout(r, delayMs))
  const ctx = await rpc<BotContext>(env, 'wa_bot_context', { p_job: job })
  if (ctx.skip) return
  let answer: BotAnswer
  try {
    answer = await askClaude(ctx)
  } catch (e) {
    // Sem resposta da IA: não deixa o cliente sem retorno; passa para o Brenner.
    const msg = `IA: ${(e as Error).message}`.slice(0, 300)
    let wamid: string | null = null
    try { wamid = await sendText(ctx.access_token, ctx.phone_number_id, ctx.wa_id, ctx.handoff_message) } catch { /* registra abaixo */ }
    await rpc(env, 'wa_bot_reply', { p_job: job, p_text: wamid ? ctx.handoff_message : '', p_wa_message_id: wamid, p_handoff: true, p_reason: 'robô sem resposta da IA', p_error: msg })
    return
  }
  const text = answer.resposta.trim() || (answer.transferir_para_humano ? ctx.handoff_message : '')
  let wamid: string | null = null
  let error: string | null = null
  if (text) {
    try { wamid = await sendText(ctx.access_token, ctx.phone_number_id, ctx.wa_id, text) } catch (e) { error = (e as Error).message }
  }
  await rpc(env, 'wa_bot_reply', {
    p_job: job, p_text: text, p_wa_message_id: wamid,
    p_handoff: answer.transferir_para_humano, p_reason: answer.motivo || null, p_error: error,
  })
}
