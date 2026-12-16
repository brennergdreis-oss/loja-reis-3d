import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Customer, OrderItem, Product, QuoteV } from '../lib/types'
import { money, parseNumber } from '../lib/format'
import { ItemsEditor, emptyItem, itemSubtotal, itemsToPayload, type ItemDraft } from '../components/ItemsEditor'
import { useToast } from '../components/Toast'
import { CustomerForm } from './CustomersAdmin'

const plusDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10) }

export default function QuoteForm() {
  const { id } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const [customers, setCustomers] = useState<Customer[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [customerId, setCustomerId] = useState('')
  const [items, setItems] = useState<ItemDraft[]>([emptyItem()])
  const [discount, setDiscount] = useState('')
  const [shipping, setShipping] = useState('')
  const [leadTime, setLeadTime] = useState('')
  const [validUntil, setValidUntil] = useState(plusDays(7))
  const [notes, setNotes] = useState('')
  const [number, setNumber] = useState<number | null>(null)
  const [newCustomer, setNewCustomer] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(!id)

  useEffect(() => {
    Promise.all([supabase.from('customers').select('*').order('name'), supabase.from('products').select('*').order('name')]).then(([c, p]) => {
      if (c.error || p.error) return toast(friendlyError(c.error ?? p.error), 'error')
      setCustomers(c.data as Customer[]); setProducts(p.data as Product[])
    })
    if (id) Promise.all([
      supabase.from('quotes_v').select('*').eq('id', id).single(),
      supabase.from('quote_items').select('*').eq('quote_id', id).order('position'),
    ]).then(([q, i]) => {
      if (q.error || i.error) return toast(friendlyError(q.error ?? i.error), 'error')
      const qq = q.data as QuoteV
      if (qq.status === 'convertido') { toast('Orçamento já convertido não pode ser editado.', 'error'); nav(`/gestor/orcamentos/${id}`); return }
      setNumber(qq.number); setCustomerId(qq.customer_id); setLeadTime(qq.lead_time ?? ''); setValidUntil(qq.valid_until ?? ''); setNotes(qq.notes ?? '')
      setDiscount(Number(qq.discount) ? String(qq.discount).replace('.', ',') : ''); setShipping(Number(qq.shipping) ? String(qq.shipping).replace('.', ',') : '')
      setItems((i.data as OrderItem[]).map(x => ({ product_id: x.product_id ?? '', name: x.name, description: x.description ?? '', quantity: String(x.quantity).replace('.', ','), unit_price: String(x.unit_price).replace('.', ',') })))
      setLoaded(true)
    })
  }, [id])

  const disc = parseNumber(discount) || 0, ship = parseNumber(shipping) || 0
  const total = Math.max(0, Math.round((items.reduce((s, i) => s + itemSubtotal(i), 0) - disc + ship) * 100) / 100)

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    if (!customerId) return setError('Selecione o cliente.')
    const it = itemsToPayload(items)
    if (!it.ok) return setError(it.error)
    if (!(disc >= 0) || !(ship >= 0)) return setError('Desconto e frete devem ser valores positivos.')
    setBusy(true)
    const { data, error } = await supabase.rpc('save_quote', { p: { id: id ?? null, customer_id: customerId, items: it.items, discount: disc, shipping: ship, lead_time: leadTime.trim(), valid_until: validUntil || null, notes: notes.trim() } })
    setBusy(false)
    if (error) return setError(friendlyError(error))
    toast(id ? 'Orçamento atualizado.' : 'Orçamento criado.')
    nav(`/gestor/orcamentos/${data}`, { replace: true })
  }

  if (!loaded) return <p className="muted">Carregando...</p>
  return (
    <form onSubmit={submit}>
      <Link to={id ? `/gestor/orcamentos/${id}` : '/gestor/orcamentos'} className="back">← Voltar</Link>
      <div className="page-head"><h1>{id ? `Editar orçamento nº ${number}` : 'Novo orçamento'}</h1></div>
      <div className="panel"><div className="customer-pick">
        <label className="grow">Cliente *<select required value={customerId} onChange={e => setCustomerId(e.target.value)}>
          <option value="">Selecione...</option>{customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <button type="button" className="btn btn-outline" onClick={() => setNewCustomer(true)}>+ Cliente</button>
      </div></div>
      <div className="panel"><h3>Itens</h3><ItemsEditor items={items} products={products} onChange={setItems} /></div>
      <div className="panel"><div className="form-grid">
        <label>Desconto (R$)<input inputMode="decimal" value={discount} onChange={e => setDiscount(e.target.value)} placeholder="0,00" /></label>
        <label>Frete (R$)<input inputMode="decimal" value={shipping} onChange={e => setShipping(e.target.value)} placeholder="0,00" /></label>
        <label>Prazo estimado<input value={leadTime} onChange={e => setLeadTime(e.target.value)} placeholder="Ex.: 5 dias úteis" /></label>
        <label>Validade do orçamento<input type="date" value={validUntil} onChange={e => setValidUntil(e.target.value)} /></label>
      </div>
        <label>Observações<textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} /></label></div>
      <div className="totals-bar">
        <div><span className="muted small">Total do orçamento</span><strong>{money(total)}</strong></div>
        {error && <div className="alert error">{error}</div>}
        <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Salvando...' : 'Salvar orçamento'}</button>
      </div>
      {newCustomer && <CustomerForm initial={{}} onClose={() => setNewCustomer(false)} onSaved={c => {
        setCustomers(cs => [...cs, c].sort((a, b) => a.name.localeCompare(b.name))); setCustomerId(c.id); setNewCustomer(false) }} />}
    </form>
  )
}
