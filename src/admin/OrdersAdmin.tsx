import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { OrderPartsProgress, OrderStatus, OrderV } from '../lib/types'
import { money, normalizeSearch } from '../lib/format'
import { STATUS, STATUS_ORDER, fmtDate } from '../lib/labels'
import { StatusBadge } from '../components/StatusBadge'
import { useToast } from '../components/Toast'

export default function OrdersAdmin() {
  const toast = useToast()
  const [orders, setOrders] = useState<OrderV[] | null>(null)
  const [params, setParams] = useSearchParams()
  const status = (params.get('status') ?? '') as OrderStatus | '' | 'pendentes'
  const [q, setQ] = useState('')
  const [progress, setProgress] = useState<Record<string, OrderPartsProgress>>({})

  useEffect(() => {
    supabase.from('orders_v').select('*').order('number', { ascending: false }).then(({ data, error }) => {
      if (error) { toast(friendlyError(error), 'error'); setOrders([]); return }
      setOrders(data as OrderV[])
    })
    supabase.from('order_parts_progress').select('*').then(({ data, error }) => {
      if (!error) setProgress(Object.fromEntries((data as OrderPartsProgress[]).map(p => [p.order_id, p])))
    })
  }, [])

  const counts = useMemo(() => {
    const m: Record<string, number> = {}
    for (const o of orders ?? []) m[o.status] = (m[o.status] ?? 0) + 1
    return m
  }, [orders])

  const shown = (orders ?? []).filter(o =>
    (!status || (status === 'pendentes' ? Number(o.balance) > 0 : o.status === status)) &&
    (!q || normalizeSearch(`${o.number} ${o.customer_name}`).includes(normalizeSearch(q))))

  const setStatus = (s: string) => { const n = new URLSearchParams(params); if (s) n.set('status', s); else n.delete('status'); setParams(n, { replace: true }) }

  return (
    <section>
      <div className="page-head"><h1>Pedidos</h1><Link className="btn btn-primary" to="/gestor/pedidos/novo">+ Novo pedido</Link></div>
      <nav className="chips">
        <button className={`chip ${!status ? 'active' : ''}`} onClick={() => setStatus('')}>Todos ({orders?.length ?? 0})</button>
        {STATUS_ORDER.map(s => <button key={s} className={`chip ${status === s ? 'active' : ''}`} onClick={() => setStatus(s)}>{STATUS[s].label} ({counts[s] ?? 0})</button>)}
        <button className={`chip ${status === 'pendentes' ? 'active' : ''}`} onClick={() => setStatus('pendentes')}>Com saldo pendente</button>
      </nav>
      <input className="search small" type="search" placeholder="Buscar por nº ou cliente..." value={q} onChange={e => setQ(e.target.value)} />
      {orders && orders.length === 0 && <p className="empty">Nenhum pedido ainda.</p>}
      <div className="admin-list">
        {shown.map(o => (
          <Link key={o.id} to={`/gestor/pedidos/${o.id}`} className={`admin-row clickable border-${STATUS[o.status].cls}`}>
            <div className="grow">
              <strong>nº {o.number} · {o.customer_name}</strong>
              <div className="muted small">{fmtDate(o.created_at)}{o.due_date ? ` · prazo ${fmtDate(o.due_date)}` : ''} · total {money(o.total)}
                {Number(o.balance) > 0 && <> · <span className="txt-red">saldo {money(o.balance)}</span></>}</div>
              {(() => {
                const p = progress[o.id]
                if (!p || (o.status !== 'aguardando' && o.status !== 'em_producao')) return null
                if (!p.multipart && !p.printing && p.ready === 0) return null
                return <div className="small">Produção: <strong>{p.ready} de {p.parts}</strong> {p.parts === 1 ? 'parte pronta' : 'partes prontas'}{p.printing > 0 ? <> · <span className="txt-blue">{p.printing} imprimindo</span></> : ''}</div>
              })()}
            </div>
            <StatusBadge status={o.status} />
          </Link>
        ))}
      </div>
    </section>
  )
}
