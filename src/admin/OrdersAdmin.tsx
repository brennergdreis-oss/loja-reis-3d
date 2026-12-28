import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Category, OrderPartsProgress, OrderStatus, OrderV } from '../lib/types'
import { money, normalizeSearch } from '../lib/format'
import { SHIP_STEP, SHIP_STEPS, STATUS, STATUS_ORDER, fmtDate } from '../lib/labels'
import { ShipBadge, StatusBadge } from '../components/StatusBadge'
import { useToast } from '../components/Toast'

export default function OrdersAdmin() {
  const toast = useToast()
  const [orders, setOrders] = useState<OrderV[] | null>(null)
  const [params, setParams] = useSearchParams()
  const status = (params.get('status') ?? '') as OrderStatus | '' | 'pendentes' | (typeof SHIP_STEPS)[number]
  const [q, setQ] = useState('')
  const [progress, setProgress] = useState<Record<string, OrderPartsProgress>>({})
  const [categories, setCategories] = useState<Category[]>([])
  // categorias de cada pedido, vindas dos produtos dos itens ('' = item sem categoria ou avulso)
  const [orderCats, setOrderCats] = useState<Record<string, string[]>>({})
  const cat = params.get('categoria') ?? ''
  // pedidos lançados pelo robô do WhatsApp
  const [botOrders, setBotOrders] = useState<Set<string>>(new Set())
  // pedidos fechados pelo Brenner dentro do Atendimento
  const [manualOrders, setManualOrders] = useState<Set<string>>(new Set())
  // pedidos com cobrança do site, do robô ou do Atendimento (forma de pagamento escolhida pelo cliente)
  const [siteOrders, setSiteOrders] = useState<Map<string, string>>(new Map())

  useEffect(() => {
    supabase.from('orders_v').select('*').order('number', { ascending: false }).then(({ data, error }) => {
      if (error) { toast(friendlyError(error), 'error'); setOrders([]); return }
      setOrders(data as OrderV[])
    })
    supabase.from('wa_bot_orders').select('order_id').then(({ data, error }) => {
      if (!error) setBotOrders(new Set((data as { order_id: string }[]).map(x => x.order_id)))
    })
    supabase.from('wa_manual_orders').select('order_id').then(({ data, error }) => {
      if (!error) setManualOrders(new Set((data as { order_id: string }[]).map(x => x.order_id)))
    })
    supabase.from('site_orders').select('order_id, pay_method').then(({ data, error }) => {
      if (!error) setSiteOrders(new Map((data as { order_id: string; pay_method: string }[]).map(x => [x.order_id, x.pay_method])))
    })
    supabase.from('order_parts_progress').select('*').then(({ data, error }) => {
      if (!error) setProgress(Object.fromEntries((data as OrderPartsProgress[]).map(p => [p.order_id, p])))
    })
    Promise.all([
      supabase.from('categories').select('*').order('sort_order').order('name'),
      supabase.from('order_items').select('order_id, product_id'),
      supabase.from('products').select('id, category_id'),
    ]).then(([c, i, p]) => {
      const err = c.error ?? i.error ?? p.error
      if (err) { toast(friendlyError(err), 'error'); return }
      setCategories(c.data as Category[])
      const prodCat = new Map((p.data as { id: string; category_id: string | null }[]).map(x => [x.id, x.category_id ?? '']))
      const m: Record<string, string[]> = {}
      for (const it of i.data as { order_id: string; product_id: string | null }[]) {
        const id = it.product_id ? prodCat.get(it.product_id) ?? '' : ''
        const list = (m[it.order_id] ??= [])
        if (!list.includes(id)) list.push(id)
      }
      setOrderCats(m)
    })
  }, [])

  const counts = useMemo(() => {
    const m: Record<string, number> = {}
    for (const o of orders ?? []) m[o.status] = (m[o.status] ?? 0) + 1
    return m
  }, [orders])

  const catName = (id: string) => categories.find(c => c.id === id)?.name ?? 'Sem categoria'
  const catsOf = (o: OrderV) => (orderCats[o.id] ?? []).slice().sort((a, b) => {
    const ia = categories.findIndex(c => c.id === a), ib = categories.findIndex(c => c.id === b)
    return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib)
  })
  const hasUncategorized = Object.values(orderCats).some(l => l.includes(''))

  const shown = (orders ?? []).filter(o =>
    (!cat || (orderCats[o.id] ?? []).includes(cat === 'sem' ? '' : cat)) &&
    (!status || (status === 'pendentes' ? Number(o.balance) > 0 : status in SHIP_STEP ? o.delivery_status === status : o.status === status)) &&
    (!q || normalizeSearch(`${o.number} ${o.customer_name}`).includes(normalizeSearch(q))))

  const setParam = (k: string, v: string) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); setParams(n, { replace: true }) }
  const setStatus = (s: string) => setParam('status', s)

  return (
    <section>
      <div className="page-head"><h1>Pedidos</h1><Link className="btn btn-primary" to="/gestor/pedidos/novo">+ Novo pedido</Link></div>
      <nav className="chips" style={{ flexWrap: 'wrap' }}>
        <button className={`chip ${!status ? 'active' : ''}`} onClick={() => setStatus('')}>Todos ({orders?.length ?? 0})</button>
        {STATUS_ORDER.map(s => <button key={s} className={`chip ${status === s ? 'active' : ''}`} onClick={() => setStatus(s)}>{STATUS[s].label} ({counts[s] ?? 0})</button>)}
        {SHIP_STEPS.map(s => <button key={s} className={`chip ${status === s ? 'active' : ''}`} onClick={() => setStatus(s)}>{SHIP_STEP[s]!.label} ({(orders ?? []).filter(o => o.delivery_status === s).length})</button>)}
        <button className={`chip ${status === 'pendentes' ? 'active' : ''}`} onClick={() => setStatus('pendentes')}>Com saldo pendente</button>
      </nav>
      <div className="filters">
        <input className="search small" type="search" placeholder="Buscar por nº ou cliente..." value={q} onChange={e => setQ(e.target.value)} />
        <select value={cat} onChange={e => setParam('categoria', e.target.value)} aria-label="Filtrar por categoria">
          <option value="">Todas as categorias</option>
          {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          {hasUncategorized && <option value="sem">Sem categoria / item avulso</option>}
        </select>
        {(cat || q) && <span className="muted small">{shown.length} {shown.length === 1 ? 'pedido' : 'pedidos'}</span>}
      </div>
      {orders && orders.length === 0 && <p className="empty">Nenhum pedido ainda.</p>}
      {orders && orders.length > 0 && shown.length === 0 && <p className="empty">Nenhum pedido com esses filtros.</p>}
      <div className="admin-list">
        {shown.map(o => (
          <Link key={o.id} to={`/gestor/pedidos/${o.id}`} className={`admin-row clickable border-${STATUS[o.status].cls}`}>
            <div className="grow">
              <strong>nº {o.number} · {o.customer_name}</strong>
              <div className="muted small">{fmtDate(o.created_at)}{o.due_date ? ` · prazo ${fmtDate(o.due_date)}` : ''} · total {money(o.total)}
                {Number(o.balance) > 0 && <> · <span className="txt-red">saldo {money(o.balance)}</span></>}</div>
              {botOrders.has(o.id) && <div className="row-tags">
                <span className="tag tag-blue" style={{ cursor: 'default' }}>🤖 Robô do WhatsApp</span>
                {!siteOrders.has(o.id) && Number(o.paid) === 0 && Number(o.balance) > 0 && <span className="tag tag-red" style={{ cursor: 'default' }}>PIX a conferir</span>}
              </div>}
              {manualOrders.has(o.id) && <div className="row-tags"><span className="tag tag-blue" style={{ cursor: 'default' }}>💬 Atendimento</span></div>}
              {siteOrders.has(o.id) && <div className="row-tags">
                {!botOrders.has(o.id) && !manualOrders.has(o.id) && <span className="tag tag-blue" style={{ cursor: 'default' }}>🛒 Site</span>}
                <span className="tag tag-blue" style={{ cursor: 'default' }}>{siteOrders.get(o.id) === 'pix' ? 'PIX direto' : 'Mercado Pago'}</span>
                {Number(o.paid) === 0 && Number(o.balance) > 0 && <span className="tag tag-red" style={{ cursor: 'default' }}>{siteOrders.get(o.id) === 'pix' ? 'PIX a conferir' : 'Aguardando pagamento'}</span>}
              </div>}
              {catsOf(o).length > 0 && <div className="row-tags">
                {catsOf(o).map(c => <span key={c || 'sem'} className={`tag ${c ? 'tag-blue' : 'tag-muted'}`} style={{ cursor: 'default' }}>{c ? catName(c) : 'Sem categoria'}</span>)}
              </div>}
              {(() => {
                const p = progress[o.id]
                if (!p || (o.status !== 'aguardando' && o.status !== 'em_producao')) return null
                if (!p.multipart && !p.printing && p.ready === 0) return null
                return <div className="small">Produção: <strong>{p.ready} de {p.parts}</strong> {p.parts === 1 ? 'parte pronta' : 'partes prontas'}{p.printing > 0 ? <> · <span className="txt-blue">{p.printing} imprimindo</span></> : ''}</div>
              })()}
            </div>
            <StatusBadge status={o.status} /> <ShipBadge delivery={o.delivery_status} />
          </Link>
        ))}
      </div>
    </section>
  )
}
