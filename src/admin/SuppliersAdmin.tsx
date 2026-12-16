import { useEffect, useState, type FormEvent } from 'react'
import { supabase, friendlyError } from '../lib/supabase'
import type { Supplier, SupplierPrice } from '../lib/types'
import { formatPhone, money, parseNumber, waLink } from '../lib/format'
import { SUPPLIER_KIND, fmtDate, today } from '../lib/labels'
import { useToast } from '../components/Toast'

export default function SuppliersAdmin() {
  const toast = useToast()
  const [list, setList] = useState<Supplier[] | null>(null)
  const [prices, setPrices] = useState<SupplierPrice[]>([])
  const [kind, setKind] = useState('')
  const [editing, setEditing] = useState<Partial<Supplier> | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  async function load() {
    const [s, p] = await Promise.all([supabase.from('suppliers').select('*').order('name'), supabase.from('supplier_prices').select('*').order('quoted_on', { ascending: false })])
    if (s.error || p.error) { toast(friendlyError(s.error ?? p.error), 'error'); return setList([]) }
    setList(s.data as Supplier[]); setPrices(p.data as SupplierPrice[])
  }
  useEffect(() => { load() }, [])

  async function remove(s: Supplier) {
    if (!confirm(`Excluir o fornecedor "${s.name}" e seus preços registrados?`)) return
    const { error } = await supabase.from('suppliers').delete().eq('id', s.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Fornecedor excluído.'); load()
  }
  async function removePrice(p: SupplierPrice) {
    if (!confirm(`Excluir o preço de "${p.item}"?`)) return
    const { error } = await supabase.from('supplier_prices').delete().eq('id', p.id)
    if (error) return toast(friendlyError(error), 'error')
    load()
  }

  return (
    <section>
      <div className="page-head"><h1>Fornecedores</h1><button className="btn btn-primary" onClick={() => setEditing({ kind: 'filamentos' })}>+ Novo fornecedor</button></div>
      <nav className="chips">
        <button className={`chip ${!kind ? 'active' : ''}`} onClick={() => setKind('')}>Todos</button>
        {Object.entries(SUPPLIER_KIND).map(([k, v]) => <button key={k} className={`chip ${kind === k ? 'active' : ''}`} onClick={() => setKind(k)}>{v}</button>)}
      </nav>
      {list && list.length === 0 && <p className="empty">Nenhum fornecedor cadastrado.</p>}
      <div className="admin-list">
        {list?.filter(s => !kind || s.kind === kind).map(s => {
          const ps = prices.filter(p => p.supplier_id === s.id)
          return (
            <div key={s.id} className="admin-row column">
              <div className="row-top">
                <div className="grow"><strong>{s.name}</strong>
                  <div className="muted small">{SUPPLIER_KIND[s.kind]}{s.contact ? ` · ${s.contact}` : ''}{s.phone ? ` · ${formatPhone(s.phone)}` : ''}</div></div>
                <div className="row-actions wrap">
                  {s.phone && <a className="btn btn-outline" href={waLink(s.phone, 'Olá!')} target="_blank" rel="noopener">WhatsApp</a>}
                  {s.website?.startsWith('https://') && <a className="btn btn-outline" href={s.website} target="_blank" rel="noopener">Site</a>}
                  <button className="btn btn-outline" onClick={() => setOpen(open === s.id ? null : s.id)}>Preços ({ps.length})</button>
                  <button className="btn btn-outline" onClick={() => setEditing(s)}>Editar</button>
                  <button className="btn btn-danger-outline" onClick={() => remove(s)}>Excluir</button>
                </div>
              </div>
              {s.notes && <p className="muted small">{s.notes}</p>}
              {open === s.id && <div className="prices">
                {ps.length > 0 && <div className="table-wrap"><table className="table">
                  <thead><tr><th>Item</th><th>Unid.</th><th className="r">Preço</th><th>Data</th><th></th></tr></thead>
                  <tbody>{ps.map(p => <tr key={p.id}><td>{p.item}{p.notes ? <span className="muted small"> · {p.notes}</span> : null}</td><td>{p.unit}</td><td className="r">{money(p.price)}</td><td>{fmtDate(p.quoted_on)}</td>
                    <td className="r"><button className="link danger" onClick={() => removePrice(p)}>Excluir</button></td></tr>)}</tbody>
                </table></div>}
                <PriceForm supplierId={s.id} onSaved={load} />
              </div>}
            </div>)
        })}
      </div>
      {editing && <SupplierForm initial={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} />}
    </section>
  )
}

function PriceForm({ supplierId, onSaved }: { supplierId: string; onSaved: () => void }) {
  const toast = useToast()
  const [item, setItem] = useState(''); const [unit, setUnit] = useState('kg'); const [price, setPrice] = useState(''); const [date, setDate] = useState(today())
  async function submit(e: FormEvent) {
    e.preventDefault()
    const v = parseNumber(price)
    if (!item.trim() || !(v >= 0)) return toast('Preencha item e preço válidos.', 'error')
    const { error } = await supabase.from('supplier_prices').insert({ supplier_id: supplierId, item: item.trim(), unit: unit.trim() || 'un', price: Math.round(v * 100) / 100, quoted_on: date })
    if (error) return toast(friendlyError(error), 'error')
    setItem(''); setPrice(''); toast('Preço registrado.'); onSaved()
  }
  return (
    <form className="price-form" onSubmit={submit}>
      <label>Item<input value={item} onChange={e => setItem(e.target.value)} placeholder="Ex.: PLA preto 1kg" /></label>
      <label>Unid.<input value={unit} onChange={e => setUnit(e.target.value)} /></label>
      <label>Preço (R$)<input inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="0,00" /></label>
      <label>Data<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
      <button className="btn btn-primary">Adicionar preço</button>
    </form>
  )
}

function SupplierForm({ initial, onClose, onSaved }: { initial: Partial<Supplier>; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState({ name: initial.name ?? '', kind: initial.kind ?? 'filamentos', contact: initial.contact ?? '', phone: initial.phone ?? '', website: initial.website ?? '', notes: initial.notes ?? '' })
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null)
  const toast = useToast()
  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    if (!d.name.trim()) return setError('Informe o nome.')
    if (d.website.trim() && !/^https:\/\//i.test(d.website.trim())) return setError('O site deve começar com https://')
    const row = { name: d.name.trim(), kind: d.kind, contact: d.contact.trim() || null, phone: d.phone.trim() || null, website: d.website.trim() || null, notes: d.notes.trim() || null }
    setBusy(true)
    const res = initial.id ? await supabase.from('suppliers').update(row).eq('id', initial.id) : await supabase.from('suppliers').insert(row)
    setBusy(false)
    if (res.error) return setError(friendlyError(res.error))
    toast('Fornecedor salvo.'); onSaved()
  }
  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="modal" onSubmit={submit}>
        <h2>{initial.id ? 'Editar fornecedor' : 'Novo fornecedor'}</h2>
        <label>Nome *<input required value={d.name} onChange={e => setD({ ...d, name: e.target.value })} /></label>
        <div className="form-grid">
          <label>Tipo<select value={d.kind} onChange={e => setD({ ...d, kind: e.target.value as Supplier['kind'] })}>
            {Object.entries(SUPPLIER_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Contato<input value={d.contact} onChange={e => setD({ ...d, contact: e.target.value })} /></label>
          <label>Telefone/WhatsApp<input inputMode="tel" value={d.phone} onChange={e => setD({ ...d, phone: e.target.value })} /></label>
          <label>Site<input type="url" value={d.website} onChange={e => setD({ ...d, website: e.target.value })} placeholder="https://" /></label>
        </div>
        <label>Observações<textarea rows={2} value={d.notes} onChange={e => setD({ ...d, notes: e.target.value })} /></label>
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button>
        </div>
      </form>
    </div>
  )
}
