import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { OrderV, Payment } from '../lib/types'
import { money } from '../lib/format'
import { PAY_KIND, PAY_METHOD, fmtDate, today } from '../lib/labels'
import { StatusBadge } from '../components/StatusBadge'
import { useToast } from '../components/Toast'

type PaymentRow = Payment & { orders: { number: number; customer_id: string; customers: { name: string } } }

export default function Receivables() {
  const toast = useToast()
  const [pending, setPending] = useState<OrderV[] | null>(null)
  const [payments, setPayments] = useState<PaymentRow[] | null>(null)
  const firstOfMonth = today().slice(0, 8) + '01'
  const [from, setFrom] = useState(firstOfMonth)
  const [to, setTo] = useState(today())

  useEffect(() => {
    supabase.from('orders_v').select('*').gt('balance', 0).order('created_at').then(({ data, error }) => {
      if (error) { toast(friendlyError(error), 'error'); return setPending([]) }
      setPending(data as OrderV[])
    })
  }, [])
  useEffect(() => {
    supabase.from('payments').select('*, orders(number, customer_id, customers(name))').gte('paid_on', from).lte('paid_on', to)
      .order('paid_on', { ascending: false }).order('created_at', { ascending: false })
      .then(({ data, error }) => {
        if (error) { toast(friendlyError(error), 'error'); return setPayments([]) }
        setPayments(data as unknown as PaymentRow[])
      })
  }, [from, to])

  const byCustomer = useMemo(() => {
    const m = new Map<string, { id: string; name: string; total: number; count: number }>()
    for (const o of pending ?? []) {
      const e = m.get(o.customer_id) ?? { id: o.customer_id, name: o.customer_name, total: 0, count: 0 }
      e.total += Number(o.balance); e.count++; m.set(o.customer_id, e)
    }
    return [...m.values()].sort((a, b) => b.total - a.total)
  }, [pending])
  const totalPending = byCustomer.reduce((s, c) => s + c.total, 0)
  const totalReceived = (payments ?? []).reduce((s, p) => s + Number(p.amount), 0)

  return (
    <section>
      <div className="page-head"><h1>Recebimentos</h1></div>
      <div className="cards-3">
        <div className="stat"><span>A receber (todos os pedidos)</span><strong className="txt-red">{money(totalPending)}</strong></div>
        <div className="stat"><span>Recebido no período</span><strong className="txt-green">{money(totalReceived)}</strong></div>
        <div className="stat"><span>Pedidos com saldo</span><strong>{pending?.length ?? 0}</strong></div>
      </div>

      <h2 className="section-title">Valores pendentes por cliente</h2>
      {pending && pending.length === 0 && <p className="muted">Nenhum valor pendente. 🎉</p>}
      <div className="admin-list">
        {byCustomer.map(c => (
          <Link key={c.id} to={`/gestor/clientes/${c.id}`} className="admin-row clickable">
            <div className="grow"><strong>{c.name}</strong><div className="muted small">{c.count} pedido(s) em aberto · clique para cobrar</div></div>
            <span className="status st-red">{money(c.total)}</span>
          </Link>
        ))}
      </div>
      {pending && pending.length > 0 && (
        <details className="panel" style={{ marginTop: 12 }}><summary>Ver pedidos em aberto</summary>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Pedido</th><th>Cliente</th><th>Status</th><th className="r">Total</th><th className="r">Recebido</th><th className="r">Saldo</th></tr></thead>
            <tbody>{pending.map(o => (
              <tr key={o.id}><td><Link to={`/gestor/pedidos/${o.id}`}>nº {o.number}</Link></td><td>{o.customer_name}</td><td><StatusBadge status={o.status} /></td>
                <td className="r">{money(o.total)}</td><td className="r">{money(o.paid)}</td><td className="r txt-red">{money(o.balance)}</td></tr>
            ))}</tbody>
          </table></div>
        </details>
      )}

      <h2 className="section-title">Histórico de recebimentos</h2>
      <div className="filters">
        <label>De<input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label>Até<input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      </div>
      {payments && payments.length === 0 && <p className="muted">Nenhum recebimento no período.</p>}
      {payments && payments.length > 0 && <div className="table-wrap"><table className="table">
        <thead><tr><th>Data</th><th>Pedido</th><th>Cliente</th><th>Tipo</th><th>Forma</th><th className="r">Valor</th></tr></thead>
        <tbody>{payments.map(p => (
          <tr key={p.id}><td>{fmtDate(p.paid_on)}</td><td><Link to={`/gestor/pedidos/${p.order_id}`}>nº {p.orders.number}</Link></td>
            <td>{p.orders.customers.name}</td><td>{PAY_KIND[p.kind]}</td><td>{PAY_METHOD[p.method]}</td><td className="r">{money(p.amount)}</td></tr>
        ))}</tbody>
      </table></div>}
    </section>
  )
}
