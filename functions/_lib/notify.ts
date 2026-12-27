import { POS_VENDA_BUTTONS } from './posVenda'
import { GRAPH_FB, HttpError } from './supa'
import { waGraph } from './whatsapp'

/**
 * Modelos de mensagem (categoria Utilidade) usados nos avisos automáticos.
 * Fora da janela de 24h a Meta só entrega mensagens iniciadas pela loja com modelo aprovado.
 * O mesmo texto vai como mensagem comum quando a janela está aberta.
 */
export const TEMPLATES = {
  pedido_em_producao: {
    body: 'Olá, {{1}}! Seu pedido nº {{2}} na Reis Impressão 3D entrou em produção. Avisaremos por aqui quando ficar pronto.',
    example: ['Ana', '25'],
  },
  pedido_pronto: {
    body: 'Olá, {{1}}! Seu pedido nº {{2}} na Reis Impressão 3D está pronto. {{3}} Qualquer dúvida, é só responder esta mensagem.',
    example: ['Ana', '25', 'É só combinar a retirada respondendo esta mensagem.'],
  },
  pedido_saiu_entrega: {
    body: 'Olá, {{1}}! Seu pedido nº {{2}} da Reis Impressão 3D saiu para entrega. Qualquer dúvida, é só responder esta mensagem.',
    example: ['Ana', '25'],
  },
  lembrete_filamento: {
    body: 'Lembrete de estoque da Reis Impressão 3D: estes filamentos estão acabando: {{1}}. Registre a compra no Gestor quando chegar.',
    example: ['3D Lab PLA Branco (180 g); Multifila PETG Preto (90 g)'],
  },
  // Quem envia é o banco (pos_venda_send, migração 0039), com este mesmo texto e estes botões.
  // Pergunta só sobre o pedido: falar de depoimento ou Instagram aqui faria a Meta cobrar como Marketing.
  pos_venda: {
    body: 'Olá, {{1}}! Aqui é da Reis Impressão 3D. Você já recebeu o seu pedido nº {{2}}? Veio tudo certinho, do jeito que você queria? Toque em uma das opções abaixo.',
    example: ['Ana', '25'],
    buttons: POS_VENDA_BUTTONS,
  },
} as const satisfies Record<string, { body: string; example: readonly string[]; buttons?: readonly string[] }>
export type TemplateName = keyof typeof TEMPLATES
export const LANG = 'pt_BR'

export const templateFor = (kind: string): TemplateName => kind === 'filamento_acabando' ? 'lembrete_filamento' : kind as TemplateName

/** Texto final (o mesmo do modelo, com as variáveis preenchidas). Variáveis de modelo não aceitam quebra de linha. */
export const cleanParam = (p: string) => p.replace(/[\n\r\t]+/g, ' ').replace(/ {4,}/g, '   ').trim() || '-'
export function renderText(name: TemplateName, params: string[]): string {
  return TEMPLATES[name].body.replace(/\{\{(\d+)\}\}/g, (_, n) => cleanParam(params[Number(n) - 1] ?? ''))
}

export async function sendTemplate(token: string, phoneNumberId: string, to: string, name: TemplateName, params: string[]): Promise<string> {
  const r = await fetch(`${GRAPH_FB}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template',
      template: { name, language: { code: LANG }, components: [{ type: 'body', parameters: params.map(p => ({ type: 'text', text: cleanParam(p) })) }] },
    }),
  })
  const data = await r.json() as { messages?: { id: string }[]; error?: { message?: string; error_data?: { details?: string } } }
  if (!r.ok || data.error || !data.messages?.[0]) {
    throw new HttpError(502, `WhatsApp: ${data.error?.error_data?.details ?? data.error?.message ?? r.status}`)
  }
  return data.messages[0].id
}

/** Situação dos modelos na Meta: { pedido_pronto: 'APPROVED' | 'PENDING' | 'REJECTED' | ... } */
export async function fetchTemplateStatus(token: string, wabaId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const d = await waGraph(token, `${wabaId}/message_templates?fields=name,status,language&limit=200`)
  for (const t of (d.data as { name: string; status: string; language: string }[] | undefined) ?? []) {
    if (t.name in TEMPLATES && t.language === LANG) out[t.name] = t.status
  }
  return out
}

/** Cria na Meta os modelos que ainda não existem (vão para aprovação). */
export async function createMissingTemplates(token: string, wabaId: string, existing: Record<string, string>, only?: string) {
  const created: string[] = []
  const errors: string[] = []
  for (const [name, t] of Object.entries(TEMPLATES)) {
    if (existing[name] || (only && name !== only)) continue
    try {
      await waGraph(token, `${wabaId}/message_templates`, 'POST', {
        name, language: LANG, category: 'UTILITY',
        components: [
          { type: 'BODY', text: t.body, example: { body_text: [t.example] } },
          ...('buttons' in t ? [{ type: 'BUTTONS', buttons: t.buttons.map(text => ({ type: 'QUICK_REPLY', text })) }] : []),
        ],
      })
      created.push(name)
    } catch (e) { errors.push(`${name}: ${(e as Error).message}`) }
  }
  return { created, errors }
}
