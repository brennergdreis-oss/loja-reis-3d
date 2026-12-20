import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { OrderPart, OrderV } from '../lib/types'
import { fmtDate, fmtDateTime } from '../lib/labels'
import { fmtQty } from '../lib/parts'
import { StatusBadge } from '../components/StatusBadge'
import { useToast } from '../components/Toast'
import { OrderParts } from './OrderParts'
import { ProductionQueue } from './ProductionQueue'

type Printing = OrderPart & { orders: { number: number; customers: { name: string } | null } | null }

/** Tudo o que está para produzir: o que está imprimindo agora e o andamento de cada pedido em aberto. */
export default function Production() {
  const toast = useToast()
  const [orders, setOrders] = useState<OrderV[] | null>(null)
  const [printing, setPrinting] = useState<Printing[]>([])
  const [tick, setTick] = useState(0)
  // pedidos do robô do WhatsApp ainda sem o PIX conferido
  const [bot, setBot] = useState<Set<string>>(new Set())
  // pedidos do site ainda sem pagamento (PIX direto a conferir ou Mercado Pago não pago)
  const [site, setSite] = useState<Map<string, string>>(new Map())

  async function load() {
    const [o, p] = await Promise.all([
      supabase.from('orders_v').select('*').in('status', ['aguardando', 'em_producao']).order('due_date', { nullsFirst: false }).order('number'),
      supabase.from('order_parts').select('*, orders(number, customers(name))').eq('status', 'imprimindo').order('started_at'),
    ])
    if (o.error) { toast(friendlyError(o.error), 'error'); setOrders([]); return }
    // em produção primeiro, depois os que aguardam (cada grupo por prazo)
    const list = o.data as OrderV[]
    setOrders([...list.filter(x => x.status === 'em_producao'), ...list.filter(x => x.status === 'aguardando')])
    if (!p.error) setPrinting(p.data as unknown as Printing[])
    const b = await supabase.from('wa_bot_orders').select('order_id').in('order_id', list.map(x => x.id))
    if (!b.error) setBot(new Set((b.data as { order_id: string }[]).map(x => x.order_id)))
    const so = await supabase.from('site_orders').select('order_id, pay_method').in('order_id', list.map(x => x.id))
    if (!so.error) setSite(new Map((so.data as { order_id: string; pay_method: string }[]).map(x => [x.order_id, x.pay_method])))
  }
  useEffect(() => { load() }, [tick])

  if (!orders) return <p className="muted">Carregando...</p>
  const refresh = () => setTick(t => t + 1)

  return (
    <section>
      <div className="page-head"><h1>Produção</h1></div>

      <h2 className="section-title">Imprimindo agora</h2>
      {printing.length === 0 ? <p className="muted">Nenhuma parte marcada como imprimindo.</p> : (
        <div className="admin-list">
          {printing.map(p => (
            <Link key={p.id} to={`/gestor/pedidos/${p.order_id}`} className="admin-row clickable">
              <div className="grow">
                <strong>{p.printer_name ?? 'Impressora?'}</strong>: {p.item_name} · {p.name}
                {Number(p.quantity) > 1 && <> ({fmtQty(p.job_qty ?? Number(p.quantity) - Number(p.done_qty))} de {fmtQty(p.quantity)} un.)</>}
                <div className="muted small">Pedido nº {p.orders?.number} · {p.orders?.customers?.name}{p.started_at ? ` · desde ${fmtDateTime(p.started_at)}` : ''}</div>
              </div>
              <span className="tag tag-blue" style={{ cursor: 'inherit' }}>Imprimindo</span>
            </Link>))}
        </div>)}

      <ProductionQueue reloadKey={String(tick)} busyPrinters={printing.map(p => p.printer_name ?? '').filter(Boolean)} onChanged={refresh} />

      <h2 className="section-title">Pedidos em aberto</h2>
      {orders.length === 0 && <p className="empty">Nenhum pedido aguardando ou em produção.</p>}
      {orders.map(o => (
        <div key={o.id} className="panel">
          <div className="production-head">
            <Link to={`/gestor/pedidos/${o.id}`}><strong>Pedido nº {o.number} · {o.customer_name}</strong></Link>
            {bot.has(o.id) && !site.has(o.id) && Number(o.paid) === 0 && Number(o.balance) > 0 && <> <span className="tag tag-red" style={{ cursor: 'default' }}>PIX a conferir</span></>}
            {site.has(o.id) && Number(o.paid) === 0 && Number(o.balance) > 0 && <> <span className="tag tag-red" style={{ cursor: 'default' }}>{site.get(o.id) === 'pix' ? 'PIX a conferir' : 'Não pago (site)'}</span></>}
            <StatusBadge status={o.status} />
            {o.due_date && <span className="muted small">prazo {fmtDate(o.due_date)}</span>}
          </div>
          <OrderParts orderId={o.id} compact reloadKey={String(tick)} onChanged={refresh} />
        </div>))}
    </section>
  )
}
