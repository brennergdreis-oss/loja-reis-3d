import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import QRCode from 'qrcode'
import { money, formatPhone } from './format'
import { pixPayload } from './pix'
import { DELIVERY_METHOD, DELIVERY_STATUS, STATUS, PAY_KIND, PAY_METHOD, fmtDate } from './labels'
import type { BusinessSettings, Customer, OrderItem, OrderV, Payment, StoreSettings } from './types'

export interface PdfOrder { order: OrderV; items: OrderItem[]; payments: Payment[] }

const ORANGE: [number, number, number] = [255, 106, 0]
const DARK: [number, number, number] = [11, 18, 32]

function header(doc: jsPDF, store: StoreSettings, title: string) {
  const w = doc.internal.pageSize.getWidth()
  doc.setFillColor(...DARK); doc.rect(0, 0, w, 30, 'F')
  // marca (hexágono)
  const cx = 20, cy = 15, r = 9
  const pts = Array.from({ length: 6 }, (_, i) => [cx + r * Math.cos(Math.PI / 6 + i * Math.PI / 3), cy + r * Math.sin(Math.PI / 6 + i * Math.PI / 3)])
  doc.setFillColor(...ORANGE)
  doc.lines(pts.slice(1).map((p, i) => [p[0] - pts[i][0], p[1] - pts[i][1]]), pts[0][0], pts[0][1], [1, 1], 'F', true)
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.text('R', cx, cy + 4, { align: 'center' })
  doc.setFontSize(15); doc.text(store.company_name, 34, 13)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9)
  doc.text(`WhatsApp ${formatPhone(store.whatsapp)}  ·  Instagram @${store.instagram}`, 34, 20)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text(title, w - 14, 17, { align: 'right' })
  doc.setTextColor(15, 23, 42)
}

/** PDF de pedido(s) / cobrança com produtos, pagamentos, saldo e QR Code PIX. */
export async function buildOrdersPdf(opts: {
  title: string; customer: Customer; orders: PdfOrder[]; store: StoreSettings; biz: BusinessSettings
}): Promise<jsPDF> {
  const { customer, orders, store, biz } = opts
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const w = doc.internal.pageSize.getWidth()
  header(doc, store, opts.title)
  let y = 40
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text('Cliente', 14, y)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10)
  doc.text(customer.name, 14, y + 6)
  const contact = [customer.whatsapp || customer.phone ? formatPhone(customer.whatsapp || customer.phone) : '', customer.address ?? ''].filter(Boolean)
  contact.forEach((c, i) => doc.text(doc.splitTextToSize(c, 120), 14, y + 11 + i * 5))
  doc.text(`Emitido em ${new Date().toLocaleDateString('pt-BR')}`, w - 14, y + 6, { align: 'right' })
  y += 14 + contact.length * 5

  let grandTotal = 0, grandPaid = 0
  for (const { order, items, payments } of orders) {
    grandTotal += Number(order.total); grandPaid += Number(order.paid)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11)
    doc.text(`Pedido nº ${order.number}`, 14, y + 4)
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9)
    doc.text(`${fmtDate(order.created_at)} · ${STATUS[order.status].label}`, w - 14, y + 4, { align: 'right' })
    autoTable(doc, {
      startY: y + 7, margin: { left: 14, right: 14 },
      head: [['Produto', 'Descrição', 'Qtd.', 'Valor unit.', 'Subtotal']],
      body: items.map(i => [i.name, i.description ?? '', String(Number(i.quantity)).replace('.', ','), money(i.unit_price), money(Number(i.quantity) * Number(i.unit_price))]),
      headStyles: { fillColor: DARK }, styles: { fontSize: 9, cellPadding: 2 },
      columnStyles: { 2: { halign: 'center', cellWidth: 14 }, 3: { halign: 'right', cellWidth: 26 }, 4: { halign: 'right', cellWidth: 26 } },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4
    const rows: [string, string][] = [['Itens', money(order.items_total)]]
    if (Number(order.discount)) rows.push(['Desconto', '- ' + money(order.discount)])
    if (Number(order.shipping)) rows.push(['Frete', money(order.shipping)])
    rows.push(['Total do pedido', money(order.total)])
    for (const p of payments) rows.push([`${PAY_KIND[p.kind]} recebida em ${fmtDate(p.paid_on)} (${PAY_METHOD[p.method]})`, '- ' + money(p.amount)])
    rows.push(['Saldo pendente', money(order.balance)])
    doc.setFontSize(9)
    for (const [k, v] of rows) {
      const bold = k === 'Total do pedido' || k === 'Saldo pendente'
      doc.setFont('helvetica', bold ? 'bold' : 'normal')
      doc.text(k, w - 50, y, { align: 'right' }); doc.text(v, w - 14, y, { align: 'right' }); y += 5
    }
    const delivery = `Entrega: ${DELIVERY_METHOD[order.delivery_method]} · ${DELIVERY_STATUS[order.delivery_status]}${order.delivery_info ? ' · ' + order.delivery_info : ''}`
    doc.setFont('helvetica', 'normal')
    const dl = doc.splitTextToSize(delivery, w - 28); doc.text(dl, 14, y + 1); y += dl.length * 4.5 + 6
    if (y > 250) { doc.addPage(); header(doc, store, opts.title); y = 40 }
  }

  const balance = Math.round((grandTotal - grandPaid) * 100) / 100
  if (orders.length > 1) {
    doc.setDrawColor(226, 232, 240); doc.line(14, y, w - 14, y); y += 7
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11)
    doc.text(`Total dos pedidos: ${money(grandTotal)}   ·   Recebido: ${money(grandPaid)}`, 14, y); y += 7
  }
  if (y > 215) { doc.addPage(); header(doc, store, opts.title); y = 40 }
  doc.setFillColor(255, 244, 235); doc.roundedRect(14, y, w - 28, 52, 3, 3, 'F')
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...ORANGE)
  doc.text(`Saldo a pagar: ${money(balance)}`, 20, y + 10)
  doc.setTextColor(15, 23, 42); doc.setFontSize(10)
  if (balance > 0 && biz.pix_key) {
    const payload = pixPayload({ key: biz.pix_key, name: biz.pix_holder, city: biz.pix_city, amount: balance,
      txid: 'REIS' + orders.map(o => o.order.number).join('').slice(0, 20) })
    const qr = await QRCode.toDataURL(payload, { margin: 1, width: 300 })
    doc.addImage(qr, 'PNG', w - 60, y + 4, 44, 44)
    doc.setFont('helvetica', 'normal')
    doc.text('Pague com PIX lendo o QR Code ao lado', 20, y + 18)
    doc.text(`Chave: ${biz.pix_key}`, 20, y + 25)
    doc.text(`Titular: ${biz.pix_holder} · ${biz.pix_bank}`, 20, y + 31)
    doc.setFontSize(6.5); doc.setTextColor(100, 116, 139)
    doc.text(doc.splitTextToSize('PIX copia e cola: ' + payload, w - 90), 20, y + 38)
  } else if (balance > 0) {
    doc.setFont('helvetica', 'normal'); doc.text('Chave PIX não configurada no Gestor.', 20, y + 20)
  } else {
    doc.setFont('helvetica', 'normal'); doc.text('Nenhum valor pendente. Obrigado!', 20, y + 20)
  }
  doc.setTextColor(100, 116, 139); doc.setFontSize(8)
  doc.text(`${store.store_name} · Obrigado pela preferência!`, w / 2, 290, { align: 'center' })
  return doc
}

/** PDF de orçamento. */
export async function buildQuotePdf(opts: {
  quote: import('./types').QuoteV; items: OrderItem[]; customer: Customer; store: StoreSettings
}): Promise<jsPDF> {
  const { quote, items, customer, store } = opts
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const w = doc.internal.pageSize.getWidth()
  header(doc, store, `ORÇAMENTO Nº ${quote.number}`)
  let y = 40
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text('Cliente', 14, y)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.text(customer.name, 14, y + 6)
  if (customer.whatsapp || customer.phone) doc.text(formatPhone(customer.whatsapp || customer.phone), 14, y + 11)
  doc.text(`Emitido em ${fmtDate(quote.created_at)}`, w - 14, y + 6, { align: 'right' })
  if (quote.valid_until) doc.text(`Válido até ${fmtDate(quote.valid_until)}`, w - 14, y + 11, { align: 'right' })
  y += 18
  const itemsTotal = items.reduce((s, i) => s + Number(i.quantity) * Number(i.unit_price), 0)
  autoTable(doc, {
    startY: y, margin: { left: 14, right: 14 },
    head: [['Produto', 'Descrição', 'Qtd.', 'Valor unit.', 'Subtotal']],
    body: items.map(i => [i.name, i.description ?? '', String(Number(i.quantity)).replace('.', ','), money(i.unit_price), money(Number(i.quantity) * Number(i.unit_price))]),
    headStyles: { fillColor: DARK }, styles: { fontSize: 9, cellPadding: 2 },
    columnStyles: { 2: { halign: 'center', cellWidth: 14 }, 3: { halign: 'right', cellWidth: 26 }, 4: { halign: 'right', cellWidth: 26 } },
  })
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6
  const rows: [string, string][] = [['Itens', money(itemsTotal)]]
  if (Number(quote.discount)) rows.push(['Desconto', '- ' + money(quote.discount)])
  if (Number(quote.shipping)) rows.push(['Frete', money(quote.shipping)])
  rows.push(['Total', money(quote.total)])
  for (const [k, v] of rows) {
    doc.setFont('helvetica', k === 'Total' ? 'bold' : 'normal'); doc.setFontSize(k === 'Total' ? 12 : 10)
    doc.text(k, w - 50, y, { align: 'right' }); doc.text(v, w - 14, y, { align: 'right' }); y += 6
  }
  y += 4; doc.setFont('helvetica', 'normal'); doc.setFontSize(10)
  if (quote.lead_time) { doc.text(`Prazo estimado: ${quote.lead_time}`, 14, y); y += 6 }
  if (quote.notes) { const l = doc.splitTextToSize(`Observações: ${quote.notes}`, w - 28); doc.text(l, 14, y); y += l.length * 5 }
  doc.setTextColor(100, 116, 139); doc.setFontSize(8)
  doc.text(`${store.store_name} · Orçamento sujeito à confirmação dentro da validade.`, w / 2, 290, { align: 'center' })
  return doc
}
