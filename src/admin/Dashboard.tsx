import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { FilamentV, OrderV } from '../lib/types'
import { filamentName, fmtGrams } from '../lib/filaments'
import { money } from '../lib/format'
import { fmtDate, today } from '../lib/labels'
import { StatusBadge } from '../components/StatusBadge'
import { useToast } from '../components/Toast'
import { igAutoSync } from '../lib/instagram'

export default function Dashboard() {
  const toast = useToast()
  const [orders, setOrders] = useState<OrderV[] | null>(null)
  const [cash, setCash] = useState<{ direction: string; amount: number }[]>([])
  const [products, setProducts] = useState(0)
  const [openQuotes, setOpenQuotes] = useState(0)
  const [lowFil, setLowFil] = useState<FilamentV[]>([])
  const monthStart = today().slice(0, 8) + '01'

  useEffect(() => { igAutoSync() }, [])
  useEffect(() => {
    supabase.from('filaments_v').select('*').eq('low', true).order('stock_g')
      .then(({ data, error }) => { if (!error) setLowFil(data as FilamentV[]) })
  }, [])
  useEffect(() => {
    Promise.all([
      supabase.from('orders_v').select('*').order('created_at', { ascending: false }),
      supabase.from('cash_entries').select('direction, amount').gte('occurred_on', monthStart),
      supabase.from('products').select('id', { count: 'exact', head: true }),
      supabase.from('quotes').select('id', { count: 'exact', head: true }).eq('status', 'aberto'),
    ]).then(([o, c, p, q]) => {
      const err = o.error ?? c.error ?? p.error ?? q.error
      if (err) { toast(friendlyError(err), 'error'); setOrders([]); return }
      setOrders(o.data as OrderV[]); setCash(c.data as never); setProducts(p.count ?? 0); setOpenQuotes(q.count ?? 0)
    })
  }, [])

  if (!orders) return <p className="muted">Carregando...</p>
  const inProd = orders.filter(o => o.status === 'em_producao')
  const waiting = orders.filter(o => o.status === 'aguardando')
  const receivable = orders.reduce((s, o) => s + Math.max(0, Number(o.balance)), 0)
  const income = cash.filter(c => c.direction === 'entrada').reduce((s, c) => s + Number(c.amount), 0)
  const expense = cash.filter(c => c.direction === 'saida').reduce((s, c) => s + Number(c.amount), 0)
  const t = today()
  const upcoming = orders.filter(o => o.due_date && !['concluido', 'pago'].includes(o.status) && o.delivery_status !== 'entregue')
    .sort((a, b) => a.due_date!.localeCompare(b.due_date!)).slice(0, 8)

  return (
    <section>
      <div className="page-head"><h1>Dashboard</h1>
        <div className="row-actions"><Link className="btn btn-primary" to="/gestor/pedidos/novo">+ Pedido</Link><Link className="btn btn-outline" to="/gestor/orcamentos/novo">+ Orçamento</Link></div></div>
      {lowFil.length > 0 && (
        <Link to="/gestor/filamentos" className="panel warn clickable" style={{ display: 'block' }}>
          <strong>Lembrete: comprar filamento</strong>
          <div className="small">{lowFil.map(f => `${filamentName(f)} (resta ${fmtGrams(Math.max(0, Number(f.stock_g)))})`).join(' · ')}</div>
        </Link>
      )}
      <div className="cards-4">
        <Link to="/gestor/pedidos?status=aguardando" className="stat clickable"><span>Aguardando</span><strong>{waiting.length}</strong></Link>
        <Link to="/gestor/pedidos?status=em_producao" className="stat clickable st-left-yellow"><span>Em produção</span><strong>{inProd.length}</strong></Link>
        <Link to="/gestor/recebimentos" className="stat clickable st-left-red"><span>A receber</span><strong className="txt-red">{money(receivable)}</strong></Link>
        <Link to="/gestor/orcamentos" className="stat clickable"><span>Orçamentos abertos</span><strong>{openQuotes}</strong></Link>
      </div>
      <h2 className="section-title">Este mês</h2>
      <div className="cards-4">
        <Link to="/gestor/caixa" className="stat clickable"><span>Receitas</span><strong className="txt-green">{money(income)}</strong></Link>
        <Link to="/gestor/caixa" className="stat clickable"><span>Despesas</span><strong className="txt-red">{money(expense)}</strong></Link>
        <Link to="/gestor/caixa" className="stat clickable"><span>Lucro</span><strong className={income - expense < 0 ? 'txt-red' : ''}>{money(income - expense)}</strong></Link>
        <Link to="/gestor/produtos" className="stat clickable"><span>Produtos cadastrados</span><strong>{products}</strong></Link>
      </div>
      <div className="two-col">
        <div>
          <h2 className="section-title">Próximos prazos</h2>
          {upcoming.length === 0 && <p className="muted">Nenhum pedido com prazo pendente.</p>}
          <div className="admin-list">{upcoming.map(o => (
            <Link key={o.id} to={`/gestor/pedidos/${o.id}`} className="admin-row clickable">
              <div className="grow"><strong>nº {o.number} · {o.customer_name}</strong>
                <div className={`small ${o.due_date! < t ? 'txt-red' : 'muted'}`}>prazo {fmtDate(o.due_date)}{o.due_date! < t ? ' (atrasado)' : ''}</div></div>
              <StatusBadge status={o.status} /></Link>))}</div>
        </div>
        <div>
          <h2 className="section-title">Últimos pedidos</h2>
          {orders.length === 0 && <p className="muted">Nenhum pedido ainda.</p>}
          <div className="admin-list">{orders.slice(0, 8).map(o => (
            <Link key={o.id} to={`/gestor/pedidos/${o.id}`} className="admin-row clickable">
              <div className="grow"><strong>nº {o.number} · {o.customer_name}</strong><div className="muted small">{money(o.total)}</div></div>
              <StatusBadge status={o.status} /></Link>))}</div>
        </div>
      </div>
    </section>
  )
}
