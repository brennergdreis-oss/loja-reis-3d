import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Customer, CustomerV } from '../lib/types'
import { formatPhone, money, normalizeSearch } from '../lib/format'
import { useToast } from '../components/Toast'

export default function CustomersAdmin() {
  const toast = useToast()
  const [list, setList] = useState<CustomerV[] | null>(null)
  const [q, setQ] = useState('')
  const [onlyPending, setOnlyPending] = useState(false)
  const [editing, setEditing] = useState<Partial<Customer> | null>(null)

  async function load() {
    const { data, error } = await supabase.from('customers_v').select('*').order('name')
    if (error) { toast(friendlyError(error), 'error'); setList([]); return }
    setList(data as CustomerV[])
  }
  useEffect(() => { load() }, [])

  const shown = useMemo(() => (list ?? []).filter(c =>
    (!onlyPending || Number(c.balance) > 0) &&
    normalizeSearch(`${c.name} ${c.whatsapp ?? ''} ${c.phone ?? ''}`).includes(normalizeSearch(q))), [list, q, onlyPending])

  return (
    <section>
      <div className="page-head"><h1>Clientes</h1>
        <button className="btn btn-primary" onClick={() => setEditing({})}>+ Novo cliente</button></div>
      <div className="filters">
        <input className="search small" type="search" placeholder="Buscar por nome ou telefone..." value={q} onChange={e => setQ(e.target.value)} />
        <label className="check"><input type="checkbox" checked={onlyPending} onChange={e => setOnlyPending(e.target.checked)} /> Só com valores pendentes</label>
      </div>
      {list && list.length === 0 && <p className="empty">Nenhum cliente cadastrado ainda.</p>}
      <div className="admin-list">
        {shown.map(c => (
          <Link key={c.id} to={`/gestor/clientes/${c.id}`} className="admin-row clickable">
            <div className="grow">
              <strong>{c.name}</strong>
              <div className="muted small">{formatPhone(c.whatsapp || c.phone) || 'Sem telefone'} · {c.orders_count} pedido(s)</div>
            </div>
            {Number(c.balance) > 0 ? <span className="status st-red">Pendente {money(c.balance)}</span> : c.orders_count > 0 ? <span className="status st-green">Em dia</span> : null}
          </Link>
        ))}
      </div>
      {editing && <CustomerForm initial={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} />}
    </section>
  )
}

export function CustomerForm({ initial, onClose, onSaved }: { initial: Partial<Customer>; onClose: () => void; onSaved: (c: Customer) => void }) {
  const toast = useToast()
  const [d, setD] = useState({ name: initial.name ?? '', phone: initial.phone ?? '', whatsapp: initial.whatsapp ?? '', address: initial.address ?? '', notes: initial.notes ?? '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    if (!d.name.trim()) return setError('Informe o nome.')
    const row = { name: d.name.trim(), phone: d.phone.trim() || null, whatsapp: d.whatsapp.trim() || null, address: d.address.trim() || null, notes: d.notes.trim() || null }
    setBusy(true)
    const res = initial.id
      ? await supabase.from('customers').update(row).eq('id', initial.id).select().single()
      : await supabase.from('customers').insert(row).select().single()
    setBusy(false)
    if (res.error) return setError(friendlyError(res.error))
    toast(initial.id ? 'Cliente atualizado.' : 'Cliente cadastrado.')
    onSaved(res.data as Customer)
  }
  const f = (k: keyof typeof d, label: string, props: Record<string, unknown> = {}) =>
    <label>{label}<input value={d[k]} onChange={e => setD({ ...d, [k]: e.target.value })} {...props} /></label>

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="modal" onSubmit={submit}>
        <h2>{initial.id ? 'Editar cliente' : 'Novo cliente'}</h2>
        {f('name', 'Nome *', { required: true })}
        <div className="form-grid">{f('whatsapp', 'WhatsApp', { inputMode: 'tel', placeholder: '(31) 99999-9999' })}{f('phone', 'Telefone', { inputMode: 'tel' })}</div>
        <label>Endereço<textarea rows={2} value={d.address} onChange={e => setD({ ...d, address: e.target.value })} /></label>
        <label>Observações<textarea rows={3} value={d.notes} onChange={e => setD({ ...d, notes: e.target.value })} /></label>
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button>
        </div>
      </form>
    </div>
  )
}
