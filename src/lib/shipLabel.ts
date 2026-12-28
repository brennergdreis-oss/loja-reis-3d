// Etiqueta de endereçamento dos Correios (remetente + destinatário).
// Ordem das linhas do Guia de Endereçamento dos Correios: nome / rua e número /
// complemento e bairro / CEP (sem a palavra "CEP"), cidade / UF.
import type { OrderItem } from './types'

export interface LabelAddress { nome: string; rua: string; complemento: string; cep: string; cidade: string; uf: string }
export type LabelPaper = 'a4' | 'termica'
export const EMPTY_LABEL_ADDRESS: LabelAddress = { nome: '', rua: '', complemento: '', cep: '', cidade: '', uf: '' }

const UFS = new Set('AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' '))
const CEP = /(?:\bCEP\b\s*:?\s*)?(?<!\d)(\d{2}\.?\d{3})[-\s]?(\d{3})(?!\d)/i
const trimSep = (s: string) => s.replace(/^[\s,;·-]+|[\s,;·-]+$/g, '')

/** Separa um endereço escrito numa linha só. O que não der para separar fica em "rua" para conferir. */
export function parseAddress(text: string): Omit<LabelAddress, 'nome'> {
  const m = text.match(CEP)
  const cep = m ? `${m[1].replace('.', '')}-${m[2]}` : ''
  let rest = trimSep((m ? text.replace(m[0], ', ') : text).replace(/\s+/g, ' ').replace(/(\s*,\s*)+/g, ', '))
  let uf = ''
  const u = rest.match(/[\s,/-]+([A-Za-z]{2})\.?$/)
  if (u && UFS.has(u[1].toUpperCase())) { uf = u[1].toUpperCase(); rest = trimSep(rest.slice(0, u.index)) }

  const parts = rest.split(/\s*,\s*|\s+·\s+/).map(trimSep).filter(Boolean)
  let cidade = ''
  if (parts.length >= 3) {
    cidade = parts.pop()!
    // "Centro - Belo Horizonte"
    const d = cidade.lastIndexOf(' - ')
    if (d > 0) { parts.push(cidade.slice(0, d).trim()); cidade = cidade.slice(d + 3).trim() }
  }
  let rua = parts.shift() ?? ''
  const n = parts[0]?.match(/^((?:n[º°.o]?\s*)?\d+[A-Za-z]?|s\/?n[º°]?)(?=$|[\s-])(.*)$/i)
  if (n) { rua += `, ${n[1]}`; parts[0] = trimSep(n[2]) }
  return { rua, complemento: parts.filter(Boolean).join(' - '), cep, cidade, uf }
}

/** Destinatário do pedido: vale o endereço da compra; sem ele, o do cadastro do cliente. */
export function orderRecipient(deliveryInfo: string | null, customer: { name: string; address: string | null }): LabelAddress {
  // site, robô e Atendimento gravam "frete · nome · [WhatsApp] · endereço · CEP 00000-000"
  const segs = (deliveryInfo ?? '').split(' · ').map(s => s.trim())
  const at = segs.findIndex(s => /^CEP\s*\d{5}-?\d{3}$/i.test(s))
  if (at >= 2) return { nome: segs[1] && at >= 3 && !segs[1].startsWith('WhatsApp ') ? segs[1] : customer.name, ...parseAddress(`${segs[at - 1]}, ${segs[at]}`) }
  if (!customer.address?.trim() && deliveryInfo && CEP.test(deliveryInfo)) return { nome: customer.name, ...parseAddress(deliveryInfo) }
  return { nome: customer.name, ...parseAddress(customer.address ?? '') }
}

export function itemsText(items: OrderItem[]): string {
  return items.map(i => {
    const d = (i.description ?? '').replace(/\s+/g, ' ').trim()
    return `${String(Number(i.quantity)).replace('.', ',')}x ${i.name}${d && d.length <= 60 ? ` (${d})` : ''}`
  }).join('\n')
}

/** O que falta para o endereço ser aceito nos Correios. */
export function missingFields(a: LabelAddress): string[] {
  const out: string[] = []
  if (!a.nome.trim()) out.push('nome')
  if (!a.rua.trim()) out.push('rua e número')
  else if (!/\d|s\/?n/i.test(a.rua.split(',').slice(1).join(',') || a.rua.replace(/^\S+\s/, ''))) out.push('número da casa (ou s/n)')
  if (a.cep.replace(/\D/g, '').length !== 8) out.push('CEP')
  if (!a.cidade.trim()) out.push('cidade')
  if (!UFS.has(a.uf.trim().toUpperCase())) out.push('UF')
  return out
}

/** Rua, bairro e cidade pelo CEP (ViaCEP), só nos campos vazios. Se falhar, é só digitar. */
export async function fillByCep(a: LabelAddress): Promise<Partial<LabelAddress>> {
  const cep = a.cep.replace(/\D/g, '')
  if (cep.length !== 8 || (a.rua && a.cidade && a.uf)) return {}
  try {
    const v = await (await fetch(`https://viacep.com.br/ws/${cep}/json/`)).json() as { erro?: boolean; logradouro?: string; bairro?: string; localidade?: string; uf?: string }
    if (v.erro) return {}
    const out: Partial<LabelAddress> = {}
    if (!a.rua && v.logradouro) out.rua = `${v.logradouro}, `
    if (!a.rua && !a.complemento && v.bairro) out.complemento = v.bairro
    if (!a.cidade && v.localidade) out.cidade = v.localidade
    if (!a.uf && v.uf) out.uf = v.uf
    return out
  } catch { return {} }
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

/** Tamanho da etiqueta em mm: na folha A4 é o do guia dos Correios (4 por folha). */
export const LABEL_SIZE: Record<LabelPaper, [number, number]> = { a4: [138, 106], termica: [100, 150] }

export interface LabelData { number: number; to: LabelAddress; from: LabelAddress; products: string; paper: LabelPaper }

// Usados na impressão e no PDF, para as duas saírem iguais
export const cepText = (a: LabelAddress) => a.cep.replace(/\D/g, '').replace(/^(\d{5})(\d{3})$/, '$1-$2')
export const cityText = (a: LabelAddress) => [a.cidade.trim(), a.uf.trim().toUpperCase()].filter(Boolean).join(' / ')
/** Endereço comprido: letra menor para o remetente não sair da etiqueta. */
export function addressFontSize(d: LabelData): number {
  const long = Math.max(d.to.nome.length, d.to.rua.length, d.to.complemento.length)
  return long > 60 ? 12 : long > 36 ? 14 : d.paper === 'a4' ? 17 : 18
}
export function productLines(d: LabelData): string[] {
  const lines = d.products.split('\n').map(s => s.trim()).filter(Boolean)
  const max = d.paper === 'a4' ? 4 : 7
  return lines.length > max ? [...lines.slice(0, max - 1), `+ ${lines.length - max + 1} outros itens`] : lines
}

export function labelHtml(d: LabelData): string {
  const [w, h] = LABEL_SIZE[d.paper]
  const block = (a: LabelAddress) => [
    `<b class="nome">${esc(a.nome.trim())}</b>`, esc(a.rua.trim()), esc(a.complemento.trim()),
    `<span class="cep">${esc(cepText(a))}</span>&ensp;<b>${esc(cityText(a))}</b>`,
  ].filter(Boolean).map(l => `<div>${l}</div>`).join('')
  const big = addressFontSize(d)
  const shown = productLines(d)
  // preto puro: a impressora térmica não imprime tons de cinza
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Etiqueta pedido ${d.number}</title><style>
  @page { size: ${d.paper === 'a4' ? 'A4 portrait; margin: 10mm' : `${w}mm ${h}mm; margin: 0`} }
  * { box-sizing: border-box; color: #000 }
  html, body { margin: 0; background: #fff; overflow: hidden }
  .et { width: ${w}mm; height: ${d.paper === 'a4' ? h : h - 0.5}mm; padding: 4mm; display: flex; flex-direction: column; gap: 3mm; overflow: hidden;
    font: 10pt/1.3 Arial, Helvetica, sans-serif; overflow-wrap: anywhere; ${d.paper === 'a4' ? 'border: .3mm dashed #000' : ''} }
  .to { border: .7mm solid #000; padding: 3mm; font-size: ${big}pt; flex: 1 0 auto }
  .to .nome { font-size: 1.15em } .to .cep { font-size: 1.35em; font-weight: 800 }
  h1 { font-size: 9pt; letter-spacing: .4mm; margin: 0 0 1.5mm } .to h1 { font-size: 11pt }
  .prod { font-size: 9pt; flex: 0 1 auto; min-height: 0; overflow: hidden } .prod div { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden }
  .from { border-top: .3mm solid #000; padding-top: 2mm; flex: none }
  </style></head><body><div class="et">
  <div class="to"><h1>DESTINATÁRIO</h1>${block(d.to)}</div>
  ${shown.length ? `<div class="prod"><h1>CONTEÚDO · PEDIDO Nº ${d.number}</h1>${shown.map(l => `<div>${esc(l)}</div>`).join('')}</div>` : ''}
  <div class="from"><h1>REMETENTE</h1>${block(d.from)}</div>
</div></body></html>`
}
