import type { DeliveryMethod, DeliveryStatus, OrderStatus, Payment } from './types'

export const STATUS: Record<OrderStatus, { label: string; cls: string }> = {
  aguardando: { label: 'Aguardando', cls: 'st-gray' },
  em_producao: { label: 'Em produção', cls: 'st-yellow' },
  concluido: { label: 'Concluído', cls: 'st-blue' },
  aguardando_pagamento: { label: 'Aguardando pagamento', cls: 'st-red' },
  pago: { label: 'Pago', cls: 'st-green' },
}
export const STATUS_ORDER: OrderStatus[] = ['aguardando', 'em_producao', 'concluido', 'aguardando_pagamento', 'pago']

export const DELIVERY_METHOD: Record<DeliveryMethod, string> = {
  retira_local: 'Retira no local', correios_sedex: 'Correios (Sedex)', entrega: 'Entrega', plataforma: 'Envio pela plataforma',
}
export const DELIVERY_STATUS: Record<DeliveryStatus, string> = {
  pendente: 'Pendente', a_caminho: 'Encaminhado (Sedex ou em rota)', entregue: 'Entregue', retira_local: 'Retira no local', correios_sedex: 'Correios (Sedex)',
}
/** Últimas etapas do pedido, mostradas junto do status. Ficam na situação da entrega, que não mexe em pagamento. */
export const SHIP_STEP: Partial<Record<DeliveryStatus, { label: string; cls: string }>> = {
  a_caminho: { label: 'Encaminhado', cls: 'st-purple' }, entregue: { label: 'Entregue', cls: 'st-teal' },
}
export const SHIP_STEPS = ['a_caminho', 'entregue'] as const

export const PAY_METHOD: Record<Payment['method'], string> = {
  pix: 'PIX', dinheiro: 'Dinheiro', cartao: 'Cartão', transferencia: 'Transferência', outro: 'Outro',
}
export const PAY_KIND: Record<Payment['kind'], string> = { entrada: 'Entrada', parcial: 'Parcial', final: 'Final' }

export const fmtDate = (d: string | null | undefined) => {
  if (!d) return ''
  const s = d.length === 10 ? d + 'T12:00:00' : d
  return new Date(s).toLocaleDateString('pt-BR')
}
export const fmtDateTime = (d: string) => new Date(d).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
export const today = () => {
  const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10)
}

export const QUOTE_STATUS: Record<import('./types').QuoteStatus, { label: string; cls: string }> = {
  aberto: { label: 'Aberto', cls: 'st-blue' }, aprovado: { label: 'Aprovado', cls: 'st-green' },
  recusado: { label: 'Recusado', cls: 'st-gray' }, convertido: { label: 'Virou pedido', cls: 'st-yellow' },
}
export const SUPPLIER_KIND: Record<import('./types').Supplier['kind'], string> = {
  filamentos: 'Filamentos', pecas: 'Peças', equipamentos: 'Equipamentos', embalagens: 'Embalagens', diversos: 'Materiais diversos',
}
