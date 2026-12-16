import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { CashEntry } from '../lib/types'
import { money, parseNumber } from '../lib/format'
import { fmtDate, today } from '../lib/labels'
import { useToast } from '../components/Toast'

export const CASH_CATEGORIES = {
  entrada: ['vendas', 'servicos', 'aporte', 'outros'],
  saida: ['filamento', 'energia', 'pecas', 'equipamentos', 'embalagens', 'frete', 'marketing', 'taxas', 'outros'],
} as const
const CAT_LABEL: Record<string, string> = {
  vendas: 'Vendas', servicos: 'Serviços', aporte: 'Aporte', outros: 'Outros', filamento: 'Filamento', energia: 'Energia',
  pecas: 'Peças', equipamentos: 'Equipamentos', embalagens: 'Embalagens', frete: 'Frete', marketing: 'Marketing', taxas: 'Taxas',
}

type Period = 'dia' | 'semana' | 'mes' | 'personalizado'
function range(p: Period, from: string, to: string): [string, string] {
  const t = today()
  if (p === 'dia') return [t, t]
  if (p === 'mes') return [t.slice(0, 8) + '01', t]
  if (p === 'semana') {
    const d = new Date(t + 'T12:00:00'); const dow = (d.getDay() + 6) % 7 // segunda = 0
    d.setDate(d.getDate() - dow); return [d.toISOString().slice(0, 10), t]
  }
  return [from, to]
}

export default function CashFlow() {
  const toast = useToast()
  const [period, setPeriod] = useState<Period>('mes')
  const [cFrom, setCFrom] = useState(today().slice(0, 8) + '01')
  const [cTo, setCTo] = useState(today())
  const [from, to] = range(period, cFrom, cTo)
  const [entries, setEntries] = useState<CashEntry[] | null>(null)
  const [balanceBefore, setBalanceBefore] = useState(0)
  const [editing, setEditing] = useState<Partial<CashEntry> | null>(null)
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([])

  async function load() {
    const [e, prev] = await Promise.all([
      supabase.from('cash_entries').select('*').gte('occurred_on', from).lte('occurred_on', to).order('occurred_on', { ascending: false }).order('created_at', { ascending: false }),
      supabase.from('cash_entries').select('direction, amount').lt('occurred_on', from),
    ])
    if (e.error || prev.error) { toast(friendlyError(e.error ?? prev.error), 'error'); setEntries([]); return }
    setEntries(e.data as CashEntry[])
    setBalanceBefore((prev.data as { direction: string; amount: number }[]).reduce((s, x) => s + (x.direction === 'entrada' ? 1 : -1) * Number(x.amount), 0))
  }
  useEffect(() => { load() }, [from, to])
  useEffect(() => { supabase.from('suppliers').select('id, name').order('name').then(({ data }) => setSuppliers(data ?? [])) }, [])

  const inSum = (entries ?? []).filter(e => e.direction === 'entrada').reduce((s, e) => s + Number(e.amount), 0)
  const outSum = (entries ?? []).filter(e => e.direction === 'saida').reduce((s, e) => s + Number(e.amount), 0)

  async function remove(e: CashEntry) {
    if (e.payment_id) return toast('Este lançamento vem de um pagamento de pedido. Exclua o pagamento no pedido.', 'error')
    if (!confirm(`Excluir o lançamento de ${money(e.amount)}?`)) return
    const { error } = await supabase.from('cash_entries').delete().eq('id', e.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Lançamento excluído.'); load()
  }

  return (
    <section>
      <div className="page-head"><h1>Fluxo de caixa</h1>
        <div className="row-actions">
          <button className="btn btn-primary" onClick={() => setEditing({ direction: 'entrada' })}>+ Entrada</button>
          <button className="btn btn-danger-outline" onClick={() => setEditing({ direction: 'saida' })}>+ Saída</button>
        </div></div>
      <nav className="chips">
        {(['dia', 'semana', 'mes', 'personalizado'] as Period[]).map(p => (
          <button key={p} className={`chip ${period === p ? 'active' : ''}`} onClick={() => setPeriod(p)}>
            {{ dia: 'Hoje', semana: 'Esta semana', mes: 'Este mês', personalizado: 'Período' }[p]}</button>
        ))}
      </nav>
      {period === 'personalizado' && <div className="filters">
        <label>De<input type="date" value={cFrom} onChange={e => setCFrom(e.target.value)} /></label>
        <label>Até<input type="date" value={cTo} onChange={e => setCTo(e.target.value)} /></label>
      </div>}
      <p className="muted small">{fmtDate(from)} a {fmtDate(to)}</p>
      <div className="cards-4">
        <div className="stat"><span>Entradas (receitas)</span><strong className="txt-green">{money(inSum)}</strong></div>
        <div className="stat"><span>Saídas (despesas)</span><strong className="txt-red">{money(outSum)}</strong></div>
        <div className="stat"><span>Lucro do período</span><strong className={inSum - outSum < 0 ? 'txt-red' : ''}>{money(inSum - outSum)}</strong></div>
        <div className="stat"><span>Saldo em caixa ao fim</span><strong>{money(balanceBefore + inSum - outSum)}</strong></div>
      </div>
      {entries && entries.length === 0 && <p className="empty">Nenhuma movimentação no período.</p>}
      {entries && entries.length > 0 && <div className="table-wrap"><table className="table">
        <thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th className="r">Valor</th><th></th></tr></thead>
        <tbody>{entries.map(e => (
          <tr key={e.id}>
            <td>{fmtDate(e.occurred_on)}</td>
            <td>{e.description}{e.payment_id && <span className="tag tag-blue" style={{ marginLeft: 6 }}>pedido</span>}</td>
            <td>{CAT_LABEL[e.category] ?? e.category}</td>
            <td className={`r ${e.direction === 'entrada' ? 'txt-green' : 'txt-red'}`}>{e.direction === 'entrada' ? '+' : '-'} {money(e.amount)}</td>
            <td className="r nowrap">{e.payment_id ? <span className="muted small">automático</span> : <>
              <button className="link" onClick={() => setEditing(e)}>Editar</button>
              <button className="link danger" onClick={() => remove(e)}>Excluir</button></>}</td>
          </tr>))}</tbody>
      </table></div>}
      <p className="muted small">Receitas de pedidos entram automaticamente quando um pagamento é registrado (uma vez por pagamento). Veja <Link to="/gestor/recebimentos">Recebimentos</Link>.</p>
      {editing && <EntryForm initial={editing} suppliers={suppliers} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} />}
    </section>
  )
}

function EntryForm({ initial, suppliers, onClose, onSaved }: { initial: Partial<CashEntry>; suppliers: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const dir = initial.direction ?? 'entrada'
  const [amount, setAmount] = useState(initial.amount ? String(initial.amount).replace('.', ',') : '')
  const [category, setCategory] = useState<string>(initial.category ?? 'outros')
  const [date, setDate] = useState(initial.occurred_on ?? today())
  const [desc, setDesc] = useState(initial.description ?? '')
  const [supplier, setSupplier] = useState(initial.supplier_id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    const v = Math.round(parseNumber(amount) * 100) / 100
    if (!(v > 0)) return setError('Informe um valor maior que zero.')
    if (!desc.trim()) return setError('Informe uma descrição.')
    const row = { direction: dir, amount: v, category, occurred_on: date, description: desc.trim(), supplier_id: supplier || null }
    setBusy(true)
    const res = initial.id ? await supabase.from('cash_entries').update(row).eq('id', initial.id) : await supabase.from('cash_entries').insert(row)
    setBusy(false)
    if (res.error) return setError(friendlyError(res.error))
    toast('Lançamento salvo.'); onSaved()
  }
  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="modal narrow" onSubmit={submit}>
        <h2>{initial.id ? 'Editar' : 'Nova'} {dir === 'entrada' ? 'entrada' : 'saída'}</h2>
        <label>Descrição *<input required value={desc} onChange={e => setDesc(e.target.value)} placeholder={dir === 'saida' ? 'Ex.: 2 rolos de PLA' : 'Ex.: Venda na feira'} /></label>
        <div className="form-grid">
          <label>Valor (R$) *<input required inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0,00" /></label>
          <label>Data<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
          <label>Categoria<select value={category} onChange={e => setCategory(e.target.value)}>
            {CASH_CATEGORIES[dir].map(c => <option key={c} value={c}>{CAT_LABEL[c]}</option>)}</select></label>
          {dir === 'saida' && <label>Fornecedor<select value={supplier} onChange={e => setSupplier(e.target.value)}>
            <option value="">Nenhum</option>{suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
        </div>
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button>
        </div>
      </form>
    </div>
  )
}
