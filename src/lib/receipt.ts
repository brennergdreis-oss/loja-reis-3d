// Comprovante do pedido em etiqueta térmica 10 x 15 cm (a mesma das etiquetas
// do Mercado Livre, Shopee e Melhor Envio). Preto puro, sem cinza, porque a
// impressora térmica não imprime tons.
import { supabase } from './supabase'
import { money, formatPhone } from './format'
import { DELIVERY_METHOD, PAY_METHOD, STATUS, fmtDate } from './labels'
import type { Customer, OrderItem, OrderV, Payment, StoreSettings } from './types'

export interface ReceiptData {
  order: OrderV; items: OrderItem[]; payments: Payment[]; customer: Customer; store: StoreSettings; bot: boolean
}

export async function loadReceipt(orderId: string): Promise<ReceiptData> {
  const [o, i, p, s, b] = await Promise.all([
    supabase.from('orders_v').select('*').eq('id', orderId).single(),
    supabase.from('order_items').select('*').eq('order_id', orderId).order('position'),
    supabase.from('payments').select('*').eq('order_id', orderId).order('paid_on').order('created_at'),
    supabase.from('store_settings').select('*').eq('id', 1).single(),
    supabase.rpc('order_is_bot', { p_order: orderId }),
  ])
  const err = o.error ?? i.error ?? p.error ?? s.error
  if (err) throw err
  const order = o.data as OrderV
  const c = await supabase.from('customers').select('*').eq('id', order.customer_id).single()
  if (c.error) throw c.error
  return { order, items: i.data as OrderItem[], payments: p.data as Payment[], customer: c.data as Customer,
    store: s.data as StoreSettings, bot: !b.error && b.data === true }
}

const esc = (s: string | null | undefined) => (s ?? '').replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!))
const qty = (n: number | string) => String(Number(n)).replace('.', ',')

/** CEP no formato 00000-000, procurado no texto (endereço ou entrega). */
export function findCep(...texts: (string | null | undefined)[]): string | null {
  for (const t of texts) {
    const m = (t ?? '').match(/\b(\d{5})-?(\d{3})\b/)
    if (m) return `${m[1]}-${m[2]}`
  }
  return null
}

export function receiptHtml(d: ReceiptData, opts: { reprint?: boolean } = {}): string {
  const { order: o, items, payments, customer: c, store } = d
  const units = items.reduce((s, i) => s + Number(i.quantity), 0)
  const paid = Number(o.paid), balance = Number(o.balance)
  const cep = findCep(c.address, o.delivery_info)
  const origin = o.marketplace_id ? 'Marketplace' : d.bot ? 'Site / WhatsApp (atendente)' : 'Lançado no Gestor'
  const phone = c.whatsapp || c.phone
  const sameAddr = !!c.address && !!o.delivery_info && o.delivery_info.includes(c.address.trim())

  const itemRows = items.map((i, n) => {
    const sub = Number(i.quantity) * Number(i.unit_price)
    const desc = (i.description ?? '').split(/\s+·\s+|\n/).map(x => x.trim()).filter(Boolean)
    return `<div class="item">
      <div class="row"><b>${n + 1}. ${qty(i.quantity)}x ${esc(i.name)}</b><b>${money(sub)}</b></div>
      ${desc.map(x => `<div class="desc">${esc(x)}</div>`).join('')}
      ${Number(i.quantity) !== 1 ? `<div class="desc">${qty(i.quantity)} x ${money(i.unit_price)}</div>` : ''}
    </div>`
  }).join('')

  const agreed = /\bpix\b/i.test(o.notes ?? '') ? 'PIX' : null
  const payRows = payments.length
    ? payments.map(p => `<div class="row"><span>${PAY_METHOD[p.method]} em ${fmtDate(p.paid_on)}${p.notes ? ' · ' + esc(p.notes) : ''}</span><span>${money(p.amount)}</span></div>`).join('')
    : `<div>Nenhum pagamento registrado ainda.${agreed ? ` Forma combinada: <b>${agreed}</b>.` : ''}</div>`
  const payState = balance <= 0 ? 'PAGO' : paid > 0 ? `FALTA PAGAR ${money(balance)}` : `A PAGAR ${money(balance)}${agreed ? ' NO ' + agreed : ''}`

  const printedAt = new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Pedido ${o.number}</title>
<style>
  @page { size: 100mm 150mm; margin: 0 }
  * { box-sizing: border-box; color: #000 }
  html, body { margin: 0; padding: 0; background: #fff }
  body { width: 100mm; font: 8.5pt/1.2 Arial, Helvetica, sans-serif; padding: 2.5mm 3mm }
  .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: .6mm solid #000; padding-bottom: 1.5mm }
  .brand { font-weight: 700; font-size: 10pt }
  .small { font-size: 7.5pt }
  .num { text-align: right }
  .num b { display: block; font-size: 17pt; line-height: 1 }
  .flag { display: inline-block; border: .4mm solid #000; padding: 0 1.5mm; font-weight: 700; font-size: 8pt; margin-top: 1mm }
  .flag.inv { background: #000; color: #fff }
  h2 { font-size: 7.5pt; margin: 1.5mm 0 .6mm; letter-spacing: .3mm; text-transform: uppercase; border-bottom: .3mm solid #000 }
  .big { font-size: 10.5pt; font-weight: 700 }
  .cep { font-size: 13pt; font-weight: 800; letter-spacing: .3mm }
  .row { display: flex; justify-content: space-between; gap: 2mm }
  .row > :last-child { white-space: nowrap }
  .item { padding: .5mm 0; border-bottom: .2mm dashed #000; break-inside: avoid }
  .item:last-child { border-bottom: 0 }
  .desc { padding-left: 3.5mm; font-size: 8pt }
  .total { font-size: 11pt; font-weight: 800; border-top: .5mm solid #000; padding-top: .8mm; margin-top: .8mm }
  .pay { border: .5mm solid #000; padding: .6mm 1.5mm; margin-top: .8mm; font-weight: 800; font-size: 10.5pt; text-align: center }
  .pay.inv { background: #000; color: #fff }
  .foot { margin-top: 1.5mm; border-top: .3mm solid #000; padding-top: 1mm; text-align: center }
  @media print { .flag.inv, .pay.inv { -webkit-print-color-adjust: exact; print-color-adjust: exact } }
</style></head><body>
  <div class="top">
    <div><div class="brand">${esc(store.company_name)}</div>
      <div class="small">WhatsApp ${esc(formatPhone(store.whatsapp))} · @${esc(store.instagram)}</div>
      <div class="small">${new Date(o.created_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })} · ${esc(origin)}</div></div>
    <div class="num"><span class="small">PEDIDO</span><b>Nº ${o.number}</b>
      ${opts.reprint ? '<span class="flag inv">ALTERADO</span>' : ''}</div>
  </div>

  <h2>Cliente</h2>
  <div class="big">${esc(c.name)}</div>
  ${phone ? `<div>WhatsApp ${esc(formatPhone(phone))}</div>` : ''}

  <h2>Entrega · ${esc(DELIVERY_METHOD[o.delivery_method])}</h2>
  ${c.address && !sameAddr ? `<div>${esc(c.address)}</div>` : ''}
  ${o.delivery_info ? `<div>${esc(o.delivery_info)}</div>` : ''}
  ${!c.address && !o.delivery_info ? '<div>Endereço não informado.</div>' : ''}
  ${cep ? `<div class="cep">CEP ${cep}</div>` : ''}
  ${o.due_date ? `<div><b>Prazo: ${fmtDate(o.due_date)}</b></div>` : ''}

  <h2>Itens · ${items.length} ${items.length === 1 ? 'produto' : 'produtos'} · ${qty(units)} ${units === 1 ? 'unidade' : 'unidades'}</h2>
  ${itemRows}
  <div style="margin-top:1mm">
    <div class="row"><span>Itens</span><span>${money(o.items_total)}</span></div>
    ${Number(o.discount) > 0 ? `<div class="row"><span>Desconto</span><span>- ${money(o.discount)}</span></div>` : ''}
    <div class="row"><span>Frete</span><span>${Number(o.shipping) > 0 ? money(o.shipping) : 'Grátis / sem frete'}</span></div>
    <div class="row total"><span>TOTAL</span><span>${money(o.total)}</span></div>
  </div>

  <h2>Pagamento</h2>
  ${payRows}
  ${paid > 0 && balance > 0 ? `<div class="row"><span>Recebido</span><span>${money(paid)}</span></div>` : ''}
  <div class="pay ${balance <= 0 ? 'inv' : ''}">${payState}</div>

  ${o.notes ? `<h2>Observações</h2><div>${esc(o.notes)}</div>` : ''}

  <div class="foot small">Situação: ${STATUS[o.status].label} · impresso em ${printedAt}</div>
</body></html>`
}

/** Manda o comprovante para a impressora padrão (sem janela se o Chrome estiver com --kiosk-printing). */
export function printHtml(html: string): Promise<void> {
  return new Promise(resolve => {
    const f = document.createElement('iframe')
    f.setAttribute('aria-hidden', 'true')
    Object.assign(f.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' })
    document.body.appendChild(f)
    const done = () => { setTimeout(() => { f.remove(); resolve() }, 1000) }
    f.onload = () => {
      const w = f.contentWindow!
      w.addEventListener('afterprint', done, { once: true })
      setTimeout(() => { w.focus(); w.print(); setTimeout(done, 60_000) }, 150)
    }
    f.srcdoc = html
  })
}

export async function printOrderReceipt(orderId: string, opts: { auto?: boolean; reprint?: boolean } = {}): Promise<boolean> {
  if (opts.auto) {
    // marca antes de imprimir: se outro computador já pegou, não imprime de novo
    const { data, error } = await supabase.rpc('receipt_claim', { p_order: orderId, p_auto: true })
    if (error) throw error
    if (!data) return false
  }
  const d = await loadReceipt(orderId)
  await printHtml(receiptHtml(d, { reprint: opts.reprint }))
  if (!opts.auto) await supabase.rpc('receipt_claim', { p_order: orderId, p_auto: false })
  return true
}

// ---------------------------------------------------------------------
// Impressão automática: só no computador marcado (fica salvo no navegador)
// ---------------------------------------------------------------------
const KEY = 'reis3d-imprime-comprovante'
export const autoPrintHere = () => localStorage.getItem(KEY) === '1'
export const setAutoPrintHere = (on: boolean) => { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY) }

let running = false
/** Imprime o que estiver na fila. Devolve quantos comprovantes saíram. */
export async function autoPrintTick(): Promise<number> {
  if (running || !autoPrintHere()) return 0
  running = true
  let n = 0
  try {
    const { data, error } = await supabase.rpc('receipts_pending')
    if (error) throw error
    for (const r of (data ?? []) as { order_id: string; reprint: boolean }[]) {
      if (await printOrderReceipt(r.order_id, { auto: true, reprint: r.reprint })) n++
    }
    localStorage.setItem(KEY + '-ok', new Date().toISOString())
  } catch (e) {
    console.error('Impressão automática', e)
  } finally { running = false }
  return n
}
