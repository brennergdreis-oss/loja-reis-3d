import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { DeliveryStatus, OrderV } from '../lib/types'
import { DELIVERY_METHOD, DELIVERY_STATUS, fmtDate } from '../lib/labels'
import { StatusBadge } from '../components/StatusBadge'
import { useToast } from '../components/Toast'
import { notifyKick } from '../lib/whatsapp'

const GROUPS: DeliveryStatus[] = ['pendente', 'retira_local', 'correios_sedex', 'a_caminho', 'entregue']

export default function Deliveries() {
  const toast = useToast()
  const [orders, setOrders] = useState<OrderV[] | null>(null)
  const [showDelivered, setShowDelivered] = useState(false)

  async function load() {
    const { data, error } = await supabase.from('orders_v').select('*').order('due_date', { nullsFirst: false }).order('number')
    if (error) { toast(friendlyError(error), 'error'); return setOrders([]) }
    setOrders(data as OrderV[])
  }
  useEffect(() => { load() }, [])

  async function change(o: OrderV, s: DeliveryStatus) {
    const { error } = await supabase.from('orders').update({ delivery_status: s }).eq('id', o.id)
    if (error) return toast(friendlyError(error), 'error')
    toast(`Pedido nº ${o.number}: ${DELIVERY_STATUS[s]}.`)
    notifyKick()
    setOrders(os => os!.map(x => x.id === o.id ? { ...x, delivery_status: s } : x))
  }

  return (
    <section>
      <div className="page-head"><h1>Entregas</h1>
        <label className="check"><input type="checkbox" checked={showDelivered} onChange={e => setShowDelivered(e.target.checked)} /> Mostrar entregues</label></div>
      {orders && orders.length === 0 && <p className="empty">Nenhum pedido ainda.</p>}
      {GROUPS.filter(g => showDelivered || g !== 'entregue').map(g => {
        const list = (orders ?? []).filter(o => o.delivery_status === g)
        if (!list.length) return null
        return (
          <div key={g}>
            <h2 className="section-title">{DELIVERY_STATUS[g]} ({list.length})</h2>
            <div className="admin-list">
              {list.map(o => (
                <div key={o.id} className="admin-row">
                  <div className="grow">
                    <Link to={`/gestor/pedidos/${o.id}`}><strong>nº {o.number} · {o.customer_name}</strong></Link>
                    <div className="muted small">{DELIVERY_METHOD[o.delivery_method]}{o.delivery_info ? ` · ${o.delivery_info}` : ''}{o.due_date ? ` · prazo ${fmtDate(o.due_date)}` : ''}</div>
                  </div>
                  <StatusBadge status={o.status} />
                  <select className="inline-select" value={o.delivery_status} onChange={e => change(o, e.target.value as DeliveryStatus)} aria-label="Situação da entrega">
                    {Object.entries(DELIVERY_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
              ))}
            </div>
          </div>)
      })}
      <p className="muted small">O histórico de cada entrega fica na página do pedido.</p>
    </section>
  )
}
