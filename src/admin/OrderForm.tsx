import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Customer, DeliveryMethod, OrderItem, OrderV, Product } from '../lib/types'
import { money, parseNumber } from '../lib/format'
import { DELIVERY_METHOD } from '../lib/labels'
import { ItemsEditor, emptyItem, itemSubtotal, itemsToPayload, type ItemDraft } from '../components/ItemsEditor'
import { ShipQuote, cepIn } from '../components/ShipQuote'
import { fmtCep, shipDays, shipLabel, type ShipOption } from '../lib/cart'
import { useToast } from '../components/Toast'
import { CustomerForm } from './CustomersAdmin'

export default function OrderForm() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const toast = useToast()
  const [customers, setCustomers] = useState<Customer[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [customerId, setCustomerId] = useState(params.get('cliente') ?? '')
  const [items, setItems] = useState<ItemDraft[]>([emptyItem()])
  const [discount, setDiscount] = useState('')
  const [shipping, setShipping] = useState('')
  const [method, setMethod] = useState<DeliveryMethod>('retira_local')
  const [deliveryInfo, setDeliveryInfo] = useState('')
  const [cep, setCep] = useState<string | null>(null) // null = usa o CEP do pedido ou do cadastro do cliente
  const [autoInfo, setAutoInfo] = useState('') // trecho da entrega escrito pela cotação
  const [dueDate, setDueDate] = useState('')
  const [notes, setNotes] = useState('')
  const [paid, setPaid] = useState(0)
  const [number, setNumber] = useState<number | null>(null)
  const [newCustomer, setNewCustomer] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(!id)

  useEffect(() => {
    Promise.all([
      supabase.from('customers').select('*').order('name'),
      supabase.from('products').select('*').order('name'),
    ]).then(([c, p]) => {
      if (c.error || p.error) return toast(friendlyError(c.error ?? p.error), 'error')
      setCustomers(c.data as Customer[]); setProducts(p.data as Product[])
    })
    if (id) {
      Promise.all([
        supabase.from('orders_v').select('*').eq('id', id).single(),
        supabase.from('order_items').select('*').eq('order_id', id).order('position'),
      ]).then(([o, i]) => {
        if (o.error || i.error) return toast(friendlyError(o.error ?? i.error), 'error')
        const ord = o.data as OrderV
        setNumber(ord.number); setCustomerId(ord.customer_id); setPaid(Number(ord.paid))
        setDiscount(Number(ord.discount) ? String(ord.discount).replace('.', ',') : '')
        setShipping(Number(ord.shipping) ? String(ord.shipping).replace('.', ',') : '')
        setMethod(ord.delivery_method); setDeliveryInfo(ord.delivery_info ?? ''); setDueDate(ord.due_date ?? ''); setNotes(ord.notes ?? '')
        setItems((i.data as OrderItem[]).map(x => ({ product_id: x.product_id ?? '', name: x.name, description: x.description ?? '',
          quantity: String(x.quantity).replace('.', ','), unit_price: String(x.unit_price).replace('.', ',') })))
        setLoaded(true)
      })
    }
  }, [id])

  const itemsTotal = items.reduce((s, i) => s + itemSubtotal(i), 0)
  const disc = parseNumber(discount) || 0, ship = parseNumber(shipping) || 0
  const total = Math.max(0, Math.round((itemsTotal - disc + ship) * 100) / 100)

  const address = customers.find(c => c.id === customerId)?.address ?? ''
  const cepValue = cep ?? fmtCep(cepIn(deliveryInfo) || cepIn(address))

  // Opção escolhida na cotação: preenche frete, forma e informações de entrega (o que você escreveu continua)
  function pickShip(o: ShipOption) {
    const price = o.a_combinar ? 'valor a combinar com o cliente (não cobrado no pedido)' : o.price > 0 ? money(o.price) : 'grátis'
    const how = o.id === 'retirada' ? o.name : `${shipLabel(o)}${o.days != null ? `, ${shipDays(o.days)}` : ''}, ${price}`
    const rest = autoInfo && deliveryInfo.startsWith(autoInfo) ? deliveryInfo.slice(autoInfo.length).replace(/^ · /, '') : deliveryInfo
    const digits = cepValue.replace(/\D/g, '')
    const where = o.id === 'retirada' || cepIn(rest) === digits ? '' : cepIn(address) === digits ? address : `CEP ${fmtCep(digits)}`
    const next = [how, where].filter(Boolean).join(' · ')
    setCep(cepValue); setAutoInfo(next)
    setDeliveryInfo([next, rest].filter(Boolean).join(' · '))
    setShipping(o.price.toFixed(2).replace('.', ','))
    setMethod(o.id === 'retirada' ? 'retira_local' : /correios/i.test(o.company) ? 'correios_sedex' : 'entrega')
  }

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    if (!customerId) return setError('Selecione o cliente.')
    const it = itemsToPayload(items)
    if (!it.ok) return setError(it.error)
    if (!(disc >= 0) || !(ship >= 0)) return setError('Desconto e frete devem ser valores positivos.')
    if (total < paid) return setError(`O total (${money(total)}) não pode ser menor que o já recebido (${money(paid)}).`)
    setBusy(true)
    const { data, error } = await supabase.rpc('save_order', { p: {
      id: id ?? null, customer_id: customerId, items: it.items, discount: disc, shipping: ship,
      delivery_method: method, delivery_info: deliveryInfo.trim(), due_date: dueDate || null, notes: notes.trim(),
    } })
    setBusy(false)
    if (error) return setError(friendlyError(error))
    toast(id ? 'Pedido atualizado.' : 'Pedido criado.')
    nav(`/gestor/pedidos/${data}`, { replace: true })
  }

  if (!loaded) return <p className="muted">Carregando...</p>
  return (
    <form onSubmit={submit}>
      <Link to={id ? `/gestor/pedidos/${id}` : '/gestor/pedidos'} className="back">← Voltar</Link>
      <div className="page-head"><h1>{id ? `Editar pedido nº ${number}` : 'Novo pedido'}</h1></div>
      <div className="panel">
        <div className="customer-pick">
          <label className="grow">Cliente *
            <select required value={customerId} onChange={e => setCustomerId(e.target.value)}>
              <option value="">Selecione...</option>
              {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <button type="button" className="btn btn-outline" onClick={() => setNewCustomer(true)}>+ Cliente</button>
        </div>
      </div>
      <div className="panel"><h3>Itens</h3><ItemsEditor items={items} products={products} onChange={setItems} /></div>
      <div className="panel"><h3>Frete</h3>
        <ShipQuote cep={cepValue} onCep={setCep} items={items.map(i => ({ product_id: i.product_id, qty: parseNumber(i.quantity) }))} onPick={pickShip} />
      </div>
      <div className="panel">
        <div className="form-grid">
          <label>Desconto (R$)<input inputMode="decimal" value={discount} onChange={e => setDiscount(e.target.value)} placeholder="0,00" /></label>
          <label>Frete (R$)<input inputMode="decimal" value={shipping} onChange={e => setShipping(e.target.value)} placeholder="0,00" /></label>
          <label>Prazo de entrega<input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} /></label>
          <label>Forma de entrega
            <select value={method} onChange={e => setMethod(e.target.value as DeliveryMethod)}>
              {Object.entries(DELIVERY_METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
        </div>
        <label>Informações de entrega (endereço, rastreio...)<input value={deliveryInfo} onChange={e => setDeliveryInfo(e.target.value)} /></label>
        <label>Observações<textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} /></label>
      </div>
      <div className="totals-bar">
        <div><span className="muted small">Total do pedido</span><strong>{money(total)}</strong>
          {ship > 0 && <span className="muted small">Itens {money(itemsTotal)}{disc > 0 ? ` - desconto ${money(disc)}` : ''} + frete {money(ship)}</span>}
          {paid > 0 && <span className="muted small">Já recebido {money(paid)}</span>}</div>
        {error && <div className="alert error">{error}</div>}
        <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Salvando...' : 'Salvar pedido'}</button>
      </div>
      {newCustomer && <CustomerForm initial={{}} onClose={() => setNewCustomer(false)} onSaved={c => {
        setCustomers(cs => [...cs, c].sort((a, b) => a.name.localeCompare(b.name))); setCustomerId(c.id); setNewCustomer(false)
      }} />}
    </form>
  )
}
