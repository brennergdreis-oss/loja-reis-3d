import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Customer, OrderItem, QuoteStatus, QuoteV } from '../lib/types'
import { money, waLink } from '../lib/format'
import { QUOTE_STATUS, fmtDate, today } from '../lib/labels'
import { loadSettings } from '../lib/data'
import { useToast } from '../components/Toast'

export default function QuoteDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const [q, setQ] = useState<QuoteV | null>(null)
  const [items, setItems] = useState<OrderItem[]>([])
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [orderId, setOrderId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    const [a, b, o] = await Promise.all([
      supabase.from('quotes_v').select('*').eq('id', id!).maybeSingle(),
      supabase.from('quote_items').select('*').eq('quote_id', id!).order('position'),
      supabase.from('orders').select('id').eq('quote_id', id!).maybeSingle(),
    ])
    if (a.error || b.error) return toast(friendlyError(a.error ?? b.error), 'error')
    if (!a.data) { toast('Orçamento não encontrado.', 'error'); nav('/gestor/orcamentos'); return }
    setQ(a.data as QuoteV); setItems(b.data as OrderItem[]); setOrderId((o.data as { id: string } | null)?.id ?? null)
    const c = await supabase.from('customers').select('*').eq('id', (a.data as QuoteV).customer_id).single()
    if (!c.error) setCustomer(c.data as Customer)
  }
  useEffect(() => { load() }, [id])
  if (!q) return <p className="muted">Carregando...</p>

  async function setStatus(s: QuoteStatus) {
    const { error } = await supabase.from('quotes').update({ status: s }).eq('id', q!.id)
    if (error) return toast(friendlyError(error), 'error')
    toast(`Orçamento marcado como ${QUOTE_STATUS[s].label}.`); load()
  }
  async function convert() {
    if (!confirm(`Transformar o orçamento nº ${q!.number} em pedido?`)) return
    setBusy(true)
    const { data, error } = await supabase.rpc('convert_quote_to_order', { p_quote: q!.id })
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    toast('Pedido criado a partir do orçamento.'); nav(`/gestor/pedidos/${data}`)
  }
  async function remove() {
    if (q!.status === 'convertido') return toast('Orçamento já virou pedido e não pode ser excluído.', 'error')
    if (!confirm(`Excluir o orçamento nº ${q!.number}?`)) return
    const { error } = await supabase.from('quotes').delete().eq('id', q!.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Orçamento excluído.'); nav('/gestor/orcamentos')
  }
  async function pdf() {
    if (!customer) return
    setBusy(true)
    try {
      const [{ buildQuotePdf }, { store }] = await Promise.all([import('../lib/pdf'), loadSettings()])
      const doc = await buildQuotePdf({ quote: q!, items, customer, store }); doc.save(`orcamento-${q!.number}.pdf`)
    } catch (e) { toast(friendlyError(e), 'error') } finally { setBusy(false) }
  }
  const phone = customer?.whatsapp || customer?.phone
  const msg = `Olá, ${q.customer_name.split(' ')[0]}! Segue o orçamento nº ${q.number} da Reis Impressão 3D:\n\n` +
    items.map(i => `• ${String(Number(i.quantity)).replace('.', ',')}x ${i.name} - ${money(Number(i.quantity) * Number(i.unit_price))}`).join('\n') +
    (Number(q.discount) ? `\nDesconto: - ${money(q.discount)}` : '') + (Number(q.shipping) ? `\nFrete: ${money(q.shipping)}` : '') +
    `\n\n*Total: ${money(q.total)}*` + (q.lead_time ? `\nPrazo: ${q.lead_time}` : '') + (q.valid_until ? `\nVálido até ${fmtDate(q.valid_until)}` : '') +
    `\n\nPosso confirmar o pedido?`
  const expired = q.status === 'aberto' && q.valid_until && q.valid_until < today()

  return (
    <section>
      <Link to="/gestor/orcamentos" className="back">← Orçamentos</Link>
      <div className="page-head">
        <h1>Orçamento nº {q.number} <span className={`status ${QUOTE_STATUS[q.status].cls}`}>{QUOTE_STATUS[q.status].label}</span>
          {expired && <span className="status st-red" style={{ marginLeft: 6 }}>Vencido</span>}</h1>
        <div className="row-actions wrap">
          <button className="btn btn-outline" disabled={busy} onClick={pdf}>PDF</button>
          {phone && <a className="btn btn-whats" href={waLink(phone, msg)} target="_blank" rel="noopener">Enviar no WhatsApp</a>}
          {q.status !== 'convertido' && <Link className="btn btn-outline" to={`/gestor/orcamentos/${q.id}/editar`}>Editar</Link>}
          {q.status !== 'convertido' && <button className="btn btn-danger-outline" onClick={remove}>Excluir</button>}
        </div>
      </div>
      {q.status !== 'convertido' && (
        <div className="panel">
          <div className="row-actions wrap">
            {q.status !== 'aprovado' && <button className="btn btn-outline" onClick={() => setStatus('aprovado')}>Marcar como aprovado</button>}
            {q.status !== 'recusado' && <button className="btn btn-outline" onClick={() => setStatus('recusado')}>Marcar como recusado</button>}
            {q.status === 'recusado' && <button className="btn btn-outline" onClick={() => setStatus('aberto')}>Reabrir</button>}
            {q.status !== 'recusado' && <button className="btn btn-primary" disabled={busy} onClick={convert}>Transformar em pedido</button>}
          </div>
        </div>
      )}
      {orderId && <div className="panel highlight">Este orçamento virou pedido. <Link className="link" to={`/gestor/pedidos/${orderId}`}>Abrir pedido</Link></div>}
      <div className="panel">
        <div className="kv"><span>Cliente</span><Link to={`/gestor/clientes/${q.customer_id}`}>{q.customer_name}</Link></div>
        <div className="kv"><span>Criado em</span>{fmtDate(q.created_at)}</div>
        <div className="kv"><span>Validade</span>{q.valid_until ? fmtDate(q.valid_until) : '-'}</div>
        <div className="kv"><span>Prazo estimado</span>{q.lead_time || '-'}</div>
        {q.notes && <div className="kv"><span>Observações</span>{q.notes}</div>}
      </div>
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Produto</th><th>Descrição</th><th className="r">Qtd.</th><th className="r">Unit.</th><th className="r">Subtotal</th></tr></thead>
        <tbody>
          {items.map(i => <tr key={i.id}><td>{i.name}</td><td className="muted">{i.description}</td><td className="r">{String(Number(i.quantity)).replace('.', ',')}</td><td className="r">{money(i.unit_price)}</td><td className="r">{money(Number(i.quantity) * Number(i.unit_price))}</td></tr>)}
          {Number(q.discount) > 0 && <tr><td colSpan={4} className="r">Desconto</td><td className="r">- {money(q.discount)}</td></tr>}
          {Number(q.shipping) > 0 && <tr><td colSpan={4} className="r">Frete</td><td className="r">{money(q.shipping)}</td></tr>}
          <tr className="total-row"><td colSpan={4} className="r">Total</td><td className="r">{money(q.total)}</td></tr>
        </tbody>
      </table></div>
    </section>
  )
}
