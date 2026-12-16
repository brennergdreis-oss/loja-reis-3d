import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { CustomerV, OrderV, Payment } from '../lib/types'
import { formatPhone, money, waLink } from '../lib/format'
import { PAY_KIND, PAY_METHOD, fmtDate } from '../lib/labels'
import { downloadOrdersPdf, loadSettings } from '../lib/data'
import { StatusBadge } from '../components/StatusBadge'
import { PaymentDialog } from '../components/PaymentDialog'
import { useToast } from '../components/Toast'
import { CustomerForm } from './CustomersAdmin'

export default function CustomerDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const [c, setC] = useState<CustomerV | null>(null)
  const [orders, setOrders] = useState<OrderV[]>([])
  const [payments, setPayments] = useState<(Payment & { order_number: number })[]>([])
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState(false)
  const [paying, setPaying] = useState(false)
  const [busy, setBusy] = useState(false)

  async function load() {
    const [cu, o] = await Promise.all([
      supabase.from('customers_v').select('*').eq('id', id!).maybeSingle(),
      supabase.from('orders_v').select('*').eq('customer_id', id!).order('created_at', { ascending: false }),
    ])
    if (cu.error || o.error) return toast(friendlyError(cu.error ?? o.error), 'error')
    if (!cu.data) { toast('Cliente não encontrado.', 'error'); nav('/gestor/clientes'); return }
    setC(cu.data as CustomerV)
    const os = o.data as OrderV[]
    setOrders(os)
    setSel(new Set(os.filter(x => Number(x.balance) > 0).map(x => x.id)))
    if (os.length) {
      const p = await supabase.from('payments').select('*').in('order_id', os.map(x => x.id)).order('paid_on', { ascending: false })
      if (p.error) return toast(friendlyError(p.error), 'error')
      setPayments((p.data as Payment[]).map(x => ({ ...x, order_number: os.find(o => o.id === x.order_id)!.number })))
    } else setPayments([])
  }
  useEffect(() => { load() }, [id])

  if (!c) return <p className="muted">Carregando...</p>
  const open = orders.filter(o => Number(o.balance) > 0)
  const selected = open.filter(o => sel.has(o.id))
  const selBalance = selected.reduce((s, o) => s + Number(o.balance), 0)

  async function chargePdf() {
    if (!selected.length) return
    setBusy(true)
    try {
      await supabase.from('charges').insert({ customer_id: c!.id, order_ids: selected.map(o => o.id), amount: Math.round(selBalance * 100) / 100 })
      await downloadOrdersPdf('COBRANÇA', c!, selected.map(o => o.id), `cobranca-${c!.name.replace(/\s+/g, '-')}.pdf`)
    } catch (e) { toast(friendlyError(e), 'error') } finally { setBusy(false) }
  }

  async function chargeWhats() {
    try {
      const { biz } = await loadSettings()
      const lines = selected.map(o => `• Pedido nº ${o.number}: total ${money(o.total)}, pago ${money(o.paid)}, saldo ${money(o.balance)}`)
      const msg = `Olá, ${c!.name.split(' ')[0]}! Segue o resumo dos pedidos em aberto na Reis Impressão 3D:\n\n${lines.join('\n')}\n\n*Total pendente: ${money(selBalance)}*` +
        (biz.pix_key ? `\n\nPIX: ${biz.pix_key}\nTitular: ${biz.pix_holder} (${biz.pix_bank})` : '') + `\n\nObrigado!`
      window.open(waLink(c!.whatsapp || c!.phone, msg), '_blank', 'noopener')
    } catch (e) { toast(friendlyError(e), 'error') }
  }

  async function remove() {
    if (orders.length) return toast('Este cliente possui pedidos e não pode ser excluído.', 'error')
    if (!confirm(`Excluir o cliente "${c!.name}"?`)) return
    const { error } = await supabase.from('customers').delete().eq('id', c!.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Cliente excluído.'); nav('/gestor/clientes')
  }

  return (
    <section>
      <Link to="/gestor/clientes" className="back">← Clientes</Link>
      <div className="page-head">
        <h1>{c.name}</h1>
        <div className="row-actions">
          <Link className="btn btn-primary" to={`/gestor/pedidos/novo?cliente=${c.id}`}>+ Novo pedido</Link>
          <button className="btn btn-outline" onClick={() => setEditing(true)}>Editar</button>
          <button className="btn btn-danger-outline" onClick={remove}>Excluir</button>
        </div>
      </div>
      <div className="cards-3">
        <div className="stat"><span>Total em pedidos</span><strong>{money(c.orders_total)}</strong></div>
        <div className="stat"><span>Recebido</span><strong className="txt-green">{money(c.paid_total)}</strong></div>
        <div className="stat"><span>Pendente</span><strong className={Number(c.balance) > 0 ? 'txt-red' : ''}>{money(c.balance)}</strong></div>
      </div>
      <div className="panel">
        <div className="kv"><span>WhatsApp</span>{c.whatsapp ? <a href={waLink(c.whatsapp, `Olá, ${c.name.split(' ')[0]}!`)} target="_blank" rel="noopener">{formatPhone(c.whatsapp)}</a> : '-'}</div>
        <div className="kv"><span>Telefone</span>{formatPhone(c.phone) || '-'}</div>
        <div className="kv"><span>Endereço</span>{c.address || '-'}</div>
        {c.notes && <div className="kv"><span>Observações</span>{c.notes}</div>}
      </div>

      {open.length > 0 && (
        <div className="panel">
          <h3>Cobrar pedidos em aberto</h3>
          {open.map(o => (
            <label key={o.id} className="check">
              <input type="checkbox" checked={sel.has(o.id)} onChange={e => {
                const n = new Set(sel); if (e.target.checked) n.add(o.id); else n.delete(o.id); setSel(n)
              }} /> Pedido nº {o.number} · saldo {money(o.balance)}
            </label>
          ))}
          <p><strong>Total selecionado: {money(selBalance)}</strong></p>
          <div className="row-actions wrap">
            <button className="btn btn-primary" disabled={!selected.length || busy} onClick={chargePdf}>{busy ? 'Gerando...' : 'PDF de cobrança'}</button>
            <button className="btn btn-whats" disabled={!selected.length || !(c.whatsapp || c.phone)} onClick={chargeWhats}>Cobrar no WhatsApp</button>
            <button className="btn btn-outline" disabled={!selected.length} onClick={() => setPaying(true)}>Registrar pagamento</button>
          </div>
        </div>
      )}

      <h2 className="section-title">Pedidos</h2>
      {orders.length === 0 && <p className="muted">Nenhum pedido ainda.</p>}
      <div className="admin-list">
        {orders.map(o => (
          <Link key={o.id} to={`/gestor/pedidos/${o.id}`} className="admin-row clickable">
            <div className="grow"><strong>Pedido nº {o.number}</strong><div className="muted small">{fmtDate(o.created_at)} · total {money(o.total)} · saldo {money(o.balance)}</div></div>
            <StatusBadge status={o.status} />
          </Link>
        ))}
      </div>

      <h2 className="section-title">Histórico de pagamentos</h2>
      {payments.length === 0 && <p className="muted">Nenhum pagamento registrado.</p>}
      {payments.length > 0 && (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Data</th><th>Pedido</th><th>Tipo</th><th>Forma</th><th className="r">Valor</th></tr></thead>
          <tbody>{payments.map(p => (
            <tr key={p.id}><td>{fmtDate(p.paid_on)}</td><td>nº {p.order_number}</td><td>{PAY_KIND[p.kind]}</td><td>{PAY_METHOD[p.method]}</td><td className="r">{money(p.amount)}</td></tr>
          ))}</tbody>
        </table></div>
      )}

      {editing && <CustomerForm initial={c} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load() }} />}
      {paying && <PaymentDialog title="Registrar pagamento dos pedidos selecionados" max={Math.round(selBalance * 100) / 100}
        onClose={() => setPaying(false)}
        onConfirm={async p => {
          const { error } = await supabase.rpc('pay_orders', { p_order_ids: selected.map(o => o.id), p_amount: p.amount, p_method: p.method, p_paid_on: p.paid_on, p_notes: p.notes || null })
          if (error) return friendlyError(error)
          toast('Pagamento registrado e lançado no fluxo de caixa.'); setPaying(false); load(); return null
        }} />}
    </section>
  )
}
