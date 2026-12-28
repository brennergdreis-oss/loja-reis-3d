import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Customer, DeliveryStatus, OrderEvent, OrderItem, OrderStatus, OrderV, Payment } from '../lib/types'
import { money, waLink } from '../lib/format'
import { DELIVERY_METHOD, DELIVERY_STATUS, PAY_KIND, PAY_METHOD, SHIP_STEPS, SHIP_STEP, STATUS, STATUS_ORDER, fmtDate, fmtDateTime } from '../lib/labels'
import { downloadOrdersPdf } from '../lib/data'
import { ShipBadge, StatusBadge } from '../components/StatusBadge'
import { PaymentDialog } from '../components/PaymentDialog'
import { useToast } from '../components/Toast'
import { OrderFilaments } from './OrderFilaments'
import { OrderParts } from './OrderParts'
import { OrderNotices } from './OrderNotices'
import { OrderProfit } from './OrderProfit'
import { OrderTracking } from './OrderTracking'
import { OrderReview } from './OrderReview'
import { ShipLabelDialog } from './ShipLabelDialog'

interface SiteOrder { token: string; pay_method: 'mercadopago' | 'pix'; mp_status: string | null; mp_link: string | null }
const MP_STATUS: Record<string, string> = { pending: 'pendente', in_process: 'em análise', rejected: 'recusado', cancelled: 'cancelado', approved: 'aprovado', refunded: 'devolvido', charged_back: 'contestado' }

export default function OrderDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const [o, setO] = useState<OrderV | null>(null)
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [items, setItems] = useState<OrderItem[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [events, setEvents] = useState<OrderEvent[]>([])
  const [dialog, setDialog] = useState<null | 'payment' | 'mark_paid' | 'pix'>(null)
  // conversa do WhatsApp quando o pedido foi lançado pelo robô
  const [botConv, setBotConv] = useState<string | null>(null)
  // conversa em que o pedido foi fechado pelo Atendimento
  const [manualConv, setManualConv] = useState<string | null>(null)
  // cobrança do pedido (site, robô ou Atendimento)
  const [site, setSite] = useState<SiteOrder | null>(null)
  const [shipLabel, setShipLabel] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loads, setLoads] = useState(0)

  async function load() {
    const [a, b, c, d, w, so, mo] = await Promise.all([
      supabase.from('orders_v').select('*').eq('id', id!).maybeSingle(),
      supabase.from('order_items').select('*').eq('order_id', id!).order('position'),
      supabase.from('payments').select('*').eq('order_id', id!).order('paid_on').order('created_at'),
      supabase.from('order_events').select('*').eq('order_id', id!).order('created_at', { ascending: false }),
      supabase.from('wa_bot_orders').select('conversation_id').eq('order_id', id!).maybeSingle(),
      supabase.from('site_orders').select('token, pay_method, mp_status, mp_link').eq('order_id', id!).maybeSingle(),
      supabase.from('wa_manual_orders').select('conversation_id').eq('order_id', id!).maybeSingle(),
    ])
    const err = a.error ?? b.error ?? c.error ?? d.error
    if (err) return toast(friendlyError(err), 'error')
    if (!a.data) { toast('Pedido não encontrado.', 'error'); nav('/gestor/pedidos'); return }
    const ord = a.data as OrderV
    setBotConv(w.error || !w.data ? null : (w.data as { conversation_id: string }).conversation_id)
    setManualConv(mo.error || !mo.data ? null : (mo.data as { conversation_id: string }).conversation_id)
    setSite(so.error || !so.data ? null : so.data as SiteOrder)
    setO(ord); setLoads(n => n + 1); setItems(b.data as OrderItem[]); setPayments(c.data as Payment[]); setEvents(d.data as OrderEvent[])
    const cu = await supabase.from('customers').select('*').eq('id', ord.customer_id).single()
    if (!cu.error) setCustomer(cu.data as Customer)
  }
  useEffect(() => { load() }, [id])

  if (!o) return <p className="muted">Carregando...</p>
  const balance = Number(o.balance)

  async function changeStatus(s: OrderStatus) {
    if (s === o!.status) return
    if (s === 'pago') { setDialog('mark_paid'); return }
    if (!confirm(`Alterar o status do pedido nº ${o!.number} para "${STATUS[s].label}"?`)) return
    setBusy(true)
    const { error } = await supabase.from('orders').update({ status: s }).eq('id', o!.id)
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    toast(`Status alterado para ${STATUS[s].label}.`)
    load()
  }

  async function changeDelivery(s: DeliveryStatus) {
    setBusy(true)
    const { error } = await supabase.from('orders').update({ delivery_status: s }).eq('id', o!.id)
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    toast('Situação da entrega atualizada.'); load()
  }

  function changeShip(s: 'a_caminho' | 'entregue') {
    if (s === o!.delivery_status) return
    if (!confirm(`Marcar o pedido nº ${o!.number} como "${DELIVERY_STATUS[s]}"?`)) return
    changeDelivery(s)
  }

  async function removePayment(p: Payment) {
    if (!confirm(`Excluir o pagamento de ${money(p.amount)} de ${fmtDate(p.paid_on)}? O lançamento no fluxo de caixa também será removido.`)) return
    const { error } = await supabase.from('payments').delete().eq('id', p.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Pagamento excluído.'); load()
  }

  async function removeOrder() {
    if (payments.length) return toast('Exclua os pagamentos deste pedido antes de excluí-lo.', 'error')
    if (!confirm(`Excluir o pedido nº ${o!.number}? Esta ação não pode ser desfeita.`)) return
    const { error } = await supabase.from('orders').delete().eq('id', o!.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Pedido excluído.'); nav('/gestor/pedidos')
  }

  async function pdf() {
    if (!customer) return
    setBusy(true)
    try { await downloadOrdersPdf(`PEDIDO Nº ${o!.number}`, customer, [o!.id], `pedido-${o!.number}.pdf`) }
    catch (e) { toast(friendlyError(e), 'error') } finally { setBusy(false) }
  }

  const phone = customer?.whatsapp || customer?.phone
  const readyMsg = `Olá, ${o.customer_name.split(' ')[0]}! Seu pedido nº ${o.number} da Reis Impressão 3D está pronto! 🎉\n\n` +
    `Total: ${money(o.total)}\n` + (Number(o.paid) > 0 ? `Já recebido: ${money(o.paid)}\n` : '') +
    (balance > 0 ? `*Saldo pendente: ${money(balance)}*\n` : 'Pagamento: quitado ✅\n') +
    `Entrega: ${DELIVERY_METHOD[o.delivery_method]}${o.delivery_info ? ' - ' + o.delivery_info : ''}\n\nQualquer dúvida, é só chamar!`

  return (
    <section>
      <Link to="/gestor/pedidos" className="back">← Pedidos</Link>
      <div className="page-head">
        <h1>Pedido nº {o.number} <StatusBadge status={o.status} /> <ShipBadge delivery={o.delivery_status} /></h1>
        <div className="row-actions wrap">
          {o.delivery_method !== 'plataforma' && <button className="btn btn-primary" disabled={!customer} onClick={() => setShipLabel(true)}>📦 Envio pelos Correios</button>}
          <button className="btn btn-outline" disabled={busy} onClick={pdf}>PDF do pedido</button>
          <Link className="btn btn-outline" to={`/gestor/pedidos/${o.id}/editar`}>Editar</Link>
          <button className="btn btn-danger-outline" onClick={removeOrder}>Excluir</button>
        </div>
      </div>

      {botConv && !site && Number(o.paid) === 0 && balance > 0 && (
        <div className="panel highlight">
          <strong>🤖 Pedido feito pelo robô do WhatsApp.</strong> O cliente recebeu a chave PIX de {money(balance)}. Confira o comprovante na conversa e registre o pagamento.
          Antes disso, não produza o pedido.
          <div className="row-actions wrap" style={{ marginTop: 10 }}>
            <Link className="btn btn-outline" to={`/gestor/atendimento/${botConv}`}>Ver conversa</Link>
            <button className="btn btn-primary" disabled={busy} onClick={() => setDialog('pix')}>PIX conferido: registrar {money(balance)}</button>
          </div>
        </div>
      )}
      {site && (() => {
        const unpaid = Number(o.paid) === 0 && balance > 0
        const page = `${window.location.origin}/pedido/${site.token}`
        if (site.pay_method === 'pix' && unpaid) return (
          <div className="panel highlight">
            <strong>🛒 Pedido feito no site, pagamento por PIX direto.</strong> O cliente viu o QR Code de {money(balance)} na sua chave.
            Confira o comprovante (ele manda no WhatsApp) e registre o pagamento. Antes disso, não produza o pedido.
            <div className="row-actions wrap" style={{ marginTop: 10 }}>
              <a className="btn btn-outline" href={page} target="_blank" rel="noopener">Página do cliente</a>
              <button className="btn btn-primary" disabled={busy} onClick={() => setDialog('pix')}>PIX conferido: registrar {money(balance)}</button>
            </div>
          </div>)
        return (
          <p className={unpaid ? 'panel warn small' : 'muted small'}>
            {botConv ? '🤖 Pedido do robô' : manualConv ? '💬 Pedido fechado no Atendimento' : '🛒 Pedido feito no site'} · {site.pay_method === 'pix' ? 'PIX direto' : 'Mercado Pago'}
            {site.pay_method === 'mercadopago' && unpaid && <> · <strong>ainda não pago</strong>{site.mp_status ? ` (Mercado Pago: ${MP_STATUS[site.mp_status] ?? site.mp_status})` : ' (cliente ainda não pagou)'}. O pagamento entra sozinho quando o Mercado Pago aprovar.</>}
            {' · '}<a href={page} target="_blank" rel="noopener">página do cliente</a>
          </p>)
      })()}
      {manualConv && (
        <p className="muted small">💬 Fechado no Atendimento · <Link to={`/gestor/atendimento/${manualConv}`}>ver conversa</Link></p>
      )}
      {botConv && (site || !(Number(o.paid) === 0 && balance > 0)) && (
        <p className="muted small">🤖 Pedido feito pelo robô do WhatsApp · <Link to={`/gestor/atendimento/${botConv}`}>ver conversa</Link></p>
      )}

      {o.status === 'concluido' && !SHIP_STEP[o.delivery_status] && (
        <div className="panel highlight">
          <strong>Pedido concluído.</strong> Avise o cliente que está pronto{balance > 0 ? ` e informe o saldo de ${money(balance)}` : ''}.
          <div className="row-actions wrap" style={{ marginTop: 10 }}>
            {phone ? <a className="btn btn-whats" href={waLink(phone, readyMsg)} target="_blank" rel="noopener">Avisar no WhatsApp</a>
              : <span className="muted">Cliente sem WhatsApp cadastrado.</span>}
            <button className="btn btn-outline" disabled={busy} onClick={pdf}>Gerar PDF</button>
          </div>
        </div>
      )}

      <div className="cards-3">
        <div className="stat"><span>Total</span><strong>{money(o.total)}</strong></div>
        <div className="stat"><span>Recebido</span><strong className="txt-green">{money(o.paid)}</strong></div>
        <div className="stat"><span>Saldo</span><strong className={balance > 0 ? 'txt-red' : ''}>{money(balance)}</strong></div>
      </div>

      <div className="panel">
        <h3>Status</h3>
        <div className="status-picker">
          {STATUS_ORDER.map(s => (
            <button key={s} disabled={busy} className={`status-btn ${STATUS[s].cls} ${o.status === s ? 'current' : ''}`} onClick={() => changeStatus(s)}>{STATUS[s].label}</button>
          ))}
          {SHIP_STEPS.map(s => (
            <button key={s} disabled={busy} className={`status-btn ${SHIP_STEP[s]!.cls} ${o.delivery_status === s ? 'current' : ''}`} onClick={() => changeShip(s)}>{DELIVERY_STATUS[s]}</button>
          ))}
        </div>
        <p className="muted small">Marcar como “Pago” registra o saldo restante no fluxo de caixa. “Concluído”, “Encaminhado” e “Entregue” não alteram pagamentos. Para voltar uma etapa do envio, use “Situação da entrega” abaixo.</p>
      </div>

      <OrderParts orderId={o.id} reloadKey={o.updated_at} onChanged={load}
        onAllReady={o.status === 'aguardando' || o.status === 'em_producao' ? () => changeStatus('concluido') : undefined} />

      <OrderNotices orderId={o.id} reloadKey={`${o.status}|${o.delivery_status}|${o.updated_at}`} />

      <div className="panel">
        <div className="kv"><span>Cliente</span><Link to={`/gestor/clientes/${o.customer_id}`}>{o.customer_name}</Link></div>
        <div className="kv"><span>Criado em</span>{fmtDate(o.created_at)}</div>
        {o.due_date && <div className="kv"><span>Prazo</span>{fmtDate(o.due_date)}</div>}
        <div className="kv"><span>Entrega</span>{DELIVERY_METHOD[o.delivery_method]}{o.delivery_info ? ` · ${o.delivery_info}` : ''}</div>
        <div className="kv"><span>Situação da entrega</span>
          <select className="inline-select" value={o.delivery_status} onChange={e => changeDelivery(e.target.value as DeliveryStatus)}>
            {Object.entries(DELIVERY_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select></div>
        {o.notes && <div className="kv"><span>Observações</span>{o.notes}</div>}
      </div>

      <OrderTracking orderId={o.id} number={o.number} customerName={o.customer_name} phone={phone}
        deliveryStatus={o.delivery_status} reloadKey={o.updated_at} onChanged={load} />

      <OrderReview orderId={o.id} reloadKey={o.updated_at} />

      <h2 className="section-title">Itens</h2>
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Produto</th><th>Descrição</th><th className="r">Qtd.</th><th className="r">Unit.</th><th className="r">Subtotal</th></tr></thead>
        <tbody>
          {items.map(i => <tr key={i.id}><td>{i.name}</td><td className="muted">{i.description}</td><td className="r">{String(Number(i.quantity)).replace('.', ',')}</td><td className="r">{money(i.unit_price)}</td><td className="r">{money(Number(i.quantity) * Number(i.unit_price))}</td></tr>)}
          {Number(o.discount) > 0 && <tr><td colSpan={4} className="r">Desconto</td><td className="r">- {money(o.discount)}</td></tr>}
          {Number(o.shipping) > 0 && <tr><td colSpan={4} className="r">Frete</td><td className="r">{money(o.shipping)}</td></tr>}
          <tr className="total-row"><td colSpan={4} className="r">Total</td><td className="r">{money(o.total)}</td></tr>
        </tbody>
      </table></div>

      <OrderProfit orderId={o.id} reloadKey={String(loads)} />

      <OrderFilaments orderId={o.id} status={o.status} items={items} reloadKey={`${o.status}|${o.updated_at}`} />

      <div className="section-head">
        <h2 className="section-title">Pagamentos</h2>
        <button className="btn btn-primary" disabled={balance <= 0} onClick={() => setDialog('payment')}>+ Registrar pagamento</button>
      </div>
      {payments.length === 0 && <p className="muted">Nenhum pagamento registrado.</p>}
      {payments.length > 0 && <div className="table-wrap"><table className="table">
        <thead><tr><th>Data</th><th>Tipo</th><th>Forma</th><th>Obs.</th><th className="r">Valor</th><th></th></tr></thead>
        <tbody>{payments.map(p => (
          <tr key={p.id}><td>{fmtDate(p.paid_on)}</td><td>{PAY_KIND[p.kind]}</td><td>{PAY_METHOD[p.method]}</td><td className="muted">{p.notes}</td>
            <td className="r">{money(p.amount)}</td><td className="r"><button className="link danger" onClick={() => removePayment(p)}>Excluir</button></td></tr>
        ))}</tbody>
      </table></div>}

      <h2 className="section-title">Histórico</h2>
      <ul className="timeline">
        {events.map(ev => (
          <li key={ev.id}><span className="muted small">{fmtDateTime(ev.created_at)}</span>
            {ev.kind === 'status'
              ? <> Status: {ev.from_value ? `${STATUS[ev.from_value as OrderStatus]?.label ?? ev.from_value} → ` : 'criado como '}{STATUS[ev.to_value as OrderStatus]?.label ?? ev.to_value}</>
              : <> Entrega: {ev.from_value ? `${DELIVERY_STATUS[ev.from_value as DeliveryStatus] ?? ev.from_value} → ` : ''}{DELIVERY_STATUS[ev.to_value as DeliveryStatus] ?? ev.to_value}</>}
          </li>
        ))}
      </ul>

      {shipLabel && customer && <ShipLabelDialog order={o} customer={customer} items={items} onClose={() => setShipLabel(false)} />}
      {dialog === 'payment' && <PaymentDialog title={`Registrar pagamento · pedido nº ${o.number}`} max={balance} showKind
        onClose={() => setDialog(null)}
        onConfirm={async p => {
          const { error } = await supabase.from('payments').insert({ order_id: o.id, amount: p.amount, kind: p.kind ?? 'parcial', method: p.method, paid_on: p.paid_on, notes: p.notes || null })
          if (error) return friendlyError(error)
          toast('Pagamento registrado e lançado no fluxo de caixa.'); setDialog(null); load(); return null
        }} />}
      {dialog === 'pix' && <PaymentDialog title={`PIX do pedido nº ${o.number}`} max={balance} fixedAmount={balance}
        onClose={() => setDialog(null)}
        onConfirm={async p => {
          const { error } = await supabase.from('payments').insert({ order_id: o.id, amount: p.amount, kind: 'final', method: p.method, paid_on: p.paid_on, notes: p.notes || (site ? 'PIX conferido (pedido do site)' : 'PIX conferido (pedido do robô do WhatsApp)') })
          if (error) return friendlyError(error)
          toast('Pagamento registrado e lançado no fluxo de caixa. O pedido pode ir para a produção.'); setDialog(null); load(); return null
        }} />}
      {dialog === 'mark_paid' && (balance > 0
        ? <PaymentDialog title={`Marcar pedido nº ${o.number} como Pago`} max={balance} fixedAmount={balance}
            onClose={() => setDialog(null)}
            onConfirm={async p => {
              const { error } = await supabase.rpc('mark_order_paid', { p_order: o.id, p_method: p.method, p_paid_on: p.paid_on, p_notes: p.notes || null })
              if (error) return friendlyError(error)
              toast('Pedido marcado como Pago. Saldo lançado no fluxo de caixa.'); setDialog(null); load(); return null
            }} />
        : <ConfirmPaid onCancel={() => setDialog(null)} onOk={async () => {
            const { error } = await supabase.rpc('mark_order_paid', { p_order: o.id })
            if (error) return toast(friendlyError(error), 'error')
            toast('Pedido marcado como Pago.'); setDialog(null); load()
          }} />)}
    </section>
  )
}

function ConfirmPaid({ onCancel, onOk }: { onCancel: () => void; onOk: () => void }) {
  useEffect(() => { if (confirm('O pedido já está quitado. Marcar como Pago?')) onOk(); else onCancel() }, [])
  return null
}
