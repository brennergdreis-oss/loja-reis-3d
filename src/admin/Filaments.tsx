import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { FilamentMove, FilamentV, Supplier } from '../lib/types'
import { money, parseNumber } from '../lib/format'
import { fmtDate, today } from '../lib/labels'
import { ALL_MATERIALS, FILAMENT_BRANDS, filamentName, fmtGrams, fmtSpools } from '../lib/filaments'
import { useToast } from '../components/Toast'

type Dialog =
  | { kind: 'form'; filament?: FilamentV }
  | { kind: 'purchase'; filament: FilamentV }
  | { kind: 'adjust'; filament: FilamentV }
  | { kind: 'history'; filament: FilamentV }

export default function Filaments() {
  const toast = useToast()
  const [list, setList] = useState<FilamentV[] | null>(null)
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [brand, setBrand] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [dialog, setDialog] = useState<Dialog | null>(null)

  async function load() {
    const [f, s] = await Promise.all([
      supabase.from('filaments_v').select('*').order('brand').order('material').order('color'),
      supabase.from('suppliers').select('*').order('name'),
    ])
    if (f.error || s.error) { toast(friendlyError(f.error ?? s.error), 'error'); setList([]); return }
    setList(f.data as FilamentV[]); setSuppliers(s.data as Supplier[])
  }
  useEffect(() => { load() }, [])

  const brands = useMemo(() => Array.from(new Set([...Object.keys(FILAMENT_BRANDS), ...(list ?? []).map(f => f.brand)])), [list])
  const shown = (list ?? []).filter(f => (showArchived || f.active) && (!brand || f.brand === brand))
  const low = (list ?? []).filter(f => f.low)
  const total = (list ?? []).filter(f => f.active).reduce((s, f) => s + Number(f.stock_g), 0)

  async function remove(f: FilamentV) {
    if (!confirm(`Excluir "${filamentName(f)}"? O histórico de compras e consumo dele e a ficha dos produtos que usam este filamento também serão apagados. Para só tirar da lista, use "Arquivar".`)) return
    const { error } = await supabase.from('filaments').delete().eq('id', f.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Filamento excluído.'); load()
  }
  async function toggleActive(f: FilamentV) {
    const { error } = await supabase.from('filaments').update({ active: !f.active }).eq('id', f.id)
    if (error) return toast(friendlyError(error), 'error')
    toast(f.active ? 'Filamento arquivado.' : 'Filamento reativado.'); load()
  }

  return (
    <section>
      <div className="page-head"><h1>Filamentos</h1>
        <button className="btn btn-primary" onClick={() => setDialog({ kind: 'form' })}>+ Novo filamento</button></div>

      {low.length > 0 && (
        <div className="panel warn">
          <strong>Hora de comprar filamento</strong>
          <ul className="buy-list">{low.map(f => (
            <li key={f.id}><span><strong>{filamentName(f)}</strong> · resta {fmtGrams(Math.max(0, Number(f.stock_g)))}</span>
              <button className="link" onClick={() => setDialog({ kind: 'purchase', filament: f })}>Registrar compra</button></li>))}
          </ul>
        </div>
      )}

      {list && list.length > 0 && <div className="cards-3">
        <div className="stat"><span>Em estoque</span><strong>{fmtGrams(total)}</strong></div>
        <div className="stat"><span>Cores/tipos ativos</span><strong>{list.filter(f => f.active).length}</strong></div>
        <div className={`stat ${low.length ? 'st-left-red' : ''}`}><span>Para comprar</span><strong className={low.length ? 'txt-red' : ''}>{low.length}</strong></div>
      </div>}

      <nav className="chips">
        <button className={`chip ${!brand ? 'active' : ''}`} onClick={() => setBrand('')}>Todas as marcas</button>
        {brands.map(b => <button key={b} className={`chip ${brand === b ? 'active' : ''}`} onClick={() => setBrand(b)}>{b}</button>)}
        {(list ?? []).some(f => !f.active) && <button className={`chip ${showArchived ? 'active' : ''}`} onClick={() => setShowArchived(!showArchived)}>Mostrar arquivados</button>}
      </nav>

      {!list && <p className="muted">Carregando...</p>}
      {list && list.length === 0 && <p className="empty">Nenhum filamento cadastrado. Clique em “Novo filamento” e informe quanto tem de cada cor hoje.</p>}
      <div className="admin-list">
        {shown.map(f => {
          const stock = Number(f.stock_g)
          const pct = Math.max(0, Math.min(100, (stock / Number(f.spool_g)) * 100))
          return (
            <div key={f.id} className="admin-row column">
              <div className="row-top">
                <div className="grow">
                  <strong>{f.material} · {f.color}</strong> <span className="muted">{f.brand}</span>
                  {!f.active && <span className="tag tag-muted" style={{ marginLeft: 6 }}>Arquivado</span>}
                  {f.low && <span className="tag tag-red" style={{ marginLeft: 6 }}>Comprar</span>}
                  <div className="stock-line">
                    <div className="stock-bar"><span className={f.low ? 'low' : ''} style={{ width: `${stock >= Number(f.spool_g) ? 100 : pct}%` }} /></div>
                    <span className={stock < 0 ? 'txt-red' : ''}><strong>{fmtGrams(stock)}</strong> <span className="muted small">({fmtSpools(f.spools)})</span></span>
                  </div>
                  <div className="small">{spoolSplit(f)}</div>
                  <div className="muted small">Usado nos últimos 30 dias: {fmtGrams(f.used_30d_g)} · alerta abaixo de {fmtGrams(f.min_g)}</div>
                </div>
                <div className="row-actions wrap">
                  <button className="btn btn-primary" onClick={() => setDialog({ kind: 'purchase', filament: f })}>+ Compra</button>
                  <button className="btn btn-outline" onClick={() => setDialog({ kind: 'adjust', filament: f })}>Ajustar</button>
                  <button className="btn btn-outline" onClick={() => setDialog({ kind: 'history', filament: f })}>Histórico</button>
                  <button className="btn btn-outline" onClick={() => setDialog({ kind: 'form', filament: f })}>Editar</button>
                  <button className="btn btn-outline" onClick={() => toggleActive(f)}>{f.active ? 'Arquivar' : 'Reativar'}</button>
                  <button className="btn btn-danger-outline" onClick={() => remove(f)}>Excluir</button>
                </div>
              </div>
            </div>)
        })}
      </div>
      <p className="muted small" style={{ marginTop: 16 }}>
        O filamento é baixado automaticamente quando um pedido sai de “Aguardando” (entra em produção), usando a ficha de filamento de cada produto
        (em <Link to="/gestor/produtos">Produtos</Link> → Editar). No pedido dá para corrigir as quantidades e a cor usada. Se a baixa estiver ligada às impressoras (em <Link to="/gestor/impressoras">Impressoras</Link>), vale o que cada impressão gastou.
      </p>

      {dialog?.kind === 'form' && <FilamentForm filament={dialog.filament} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); load() }} />}
      {dialog?.kind === 'purchase' && <PurchaseForm filament={dialog.filament} suppliers={suppliers} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); load() }} />}
      {dialog?.kind === 'adjust' && <AdjustForm filament={dialog.filament} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); load() }} />}
      {dialog?.kind === 'history' && <History filament={dialog.filament} suppliers={suppliers} onClose={() => { setDialog(null); load() }} />}
    </section>
  )
}

function Modal({ children, onClose, busy, onSubmit, narrow = true }: {
  children: React.ReactNode; onClose: () => void; busy?: boolean; onSubmit?: (e: FormEvent) => void; narrow?: boolean
}) {
  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      {onSubmit ? <form className={`modal ${narrow ? 'narrow' : ''}`} onSubmit={onSubmit}>{children}</form>
        : <div className={`modal ${narrow ? 'narrow' : ''}`}>{children}</div>}
    </div>
  )
}

function FilamentForm({ filament, onClose, onSaved }: { filament?: FilamentV; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const knownBrand = !filament || filament.brand in FILAMENT_BRANDS
  const [brandSel, setBrandSel] = useState(filament ? (knownBrand ? filament.brand : 'outra') : '3D Lab')
  const [brandOther, setBrandOther] = useState(knownBrand ? '' : filament!.brand)
  const materials = brandSel === 'outra' ? ALL_MATERIALS : FILAMENT_BRANDS[brandSel]
  const knownMat = !filament || materials.includes(filament.material)
  const [matSel, setMatSel] = useState(filament ? (knownMat ? filament.material : 'outro') : 'PLA')
  const [matOther, setMatOther] = useState(knownMat ? '' : filament!.material)
  const [color, setColor] = useState(filament?.color ?? '')
  const [spool, setSpool] = useState(String(filament?.spool_g ?? 1000))
  const [min, setMin] = useState(String(filament?.min_g ?? 300))
  const [qty, setQty] = useState('')
  const [closed, setClosed] = useState(false)
  const [notes, setNotes] = useState(filament?.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { if (matSel !== 'outro' && !materials.includes(matSel)) setMatSel(materials[0]) }, [brandSel])

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    const brand = (brandSel === 'outra' ? brandOther : brandSel).trim()
    const material = (matSel === 'outro' ? matOther : matSel).trim()
    const spool_g = parseNumber(spool), min_g = parseNumber(min), q = parseNumber(qty)
    if (!brand || !material || !color.trim()) return setError('Informe marca, material e cor.')
    if (!(spool_g > 0)) return setError('Peso do carretel inválido.')
    if (!(min_g >= 0)) return setError('Alerta de compra inválido.')
    if (Number.isNaN(q) || q < 0) return setError('Quantidade inválida.')
    const row = { brand, material, color: color.trim(), spool_g, min_g, notes: notes.trim() || null }
    setBusy(true)
    const res = filament
      ? await supabase.from('filaments').update(row).eq('id', filament.id).select('id').single()
      : await supabase.from('filaments').insert(row).select('id').single()
    let targetId = res.data?.id as string | undefined
    let existing: { id: string; spool_g: number } | null = null
    if (res.error) {
      // já cadastrado: em vez de recusar, soma a quantidade ao filamento que já existe
      const dup = !filament && (res.error.code === '23505' || res.error.message.includes('duplicate key'))
      if (dup && q > 0) {
        const all = await supabase.from('filaments').select('id, brand, material, color, spool_g')
        const norm = (x: string) => x.trim().toLowerCase()
        existing = ((all.data ?? []) as { id: string; brand: string; material: string; color: string; spool_g: number }[])
          .find(f => norm(f.brand) === norm(brand) && norm(f.material) === norm(material) && norm(f.color) === norm(color)) ?? null
      }
      if (!existing) { setBusy(false); return setError(dup ? 'Esse filamento (marca, material e cor) já está cadastrado.' : friendlyError(res.error)) }
      targetId = existing.id
    }
    if (!filament && q > 0) {
      const perSpool = Number(existing?.spool_g ?? spool_g)
      const m = await supabase.from('filament_moves').insert({ filament_id: targetId, kind: 'ajuste', grams: Math.round(q * 100) / 100,
        sealed_delta: closed ? Math.floor(q / perSpool) : 0, notes: closed ? 'Entrada: carretel fechado' : 'Entrada: carretel aberto' })
      if (m.error) { setBusy(false); return setError(friendlyError(m.error)) }
    }
    setBusy(false)
    toast(existing ? `Já estava cadastrado: somei ${fmtGrams(q)} ${closed ? '(fechado)' : '(aberto)'} ao estoque dele.` : filament ? 'Filamento atualizado.' : 'Filamento cadastrado.'); onSaved()
  }

  return (
    <Modal onClose={onClose} busy={busy} onSubmit={submit}>
      <h2>{filament ? 'Editar filamento' : 'Novo filamento'}</h2>
      <div className="form-grid">
        <label>Marca<select value={brandSel} onChange={e => setBrandSel(e.target.value)}>
          {Object.keys(FILAMENT_BRANDS).map(b => <option key={b}>{b}</option>)}<option value="outra">Outra...</option></select></label>
        {brandSel === 'outra' && <label>Nome da marca<input value={brandOther} onChange={e => setBrandOther(e.target.value)} /></label>}
        <label>Material<select value={matSel} onChange={e => setMatSel(e.target.value)}>
          {materials.map(m => <option key={m}>{m}</option>)}<option value="outro">Outro...</option></select></label>
        {matSel === 'outro' && <label>Qual material<input value={matOther} onChange={e => setMatOther(e.target.value)} placeholder="Ex.: TPU" /></label>}
      </div>
      <label>Cor *<input required value={color} onChange={e => setColor(e.target.value)} placeholder="Ex.: Vermelho" /></label>
      <div className="form-grid">
        <label>Peso do carretel (g)<input inputMode="decimal" value={spool} onChange={e => setSpool(e.target.value)} /></label>
        <label>Avisar para comprar abaixo de (g)<input inputMode="decimal" value={min} onChange={e => setMin(e.target.value)} /></label>
      </div>
      {!filament && <>
        <label>Quantidade (g)<input inputMode="decimal" value={qty} onChange={e => setQty(e.target.value)} placeholder="Ex.: 1000" />
          <span className="muted small">{closed ? 'Ex.: 2000 para 2 carretéis fechados.' : 'Carretel aberto: pese e desconte o peso do carretel vazio.'} Se o filamento já estiver cadastrado, a quantidade é somada ao estoque dele.</span></label>
        <label className="check"><input type="checkbox" checked={closed} onChange={e => setClosed(e.target.checked)} /> Carretel fechado</label>
      </>}
      <label>Observações<textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} /></label>
      {error && <div className="alert error">{error}</div>}
      <div className="modal-actions">
        <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button>
      </div>
    </Modal>
  )
}

function PurchaseForm({ filament, suppliers, onClose, onSaved }: { filament: FilamentV; suppliers: Supplier[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const [spools, setSpools] = useState('1')
  const [cost, setCost] = useState('')
  const [date, setDate] = useState(today())
  const [supplier, setSupplier] = useState('')
  const [toCash, setToCash] = useState(true)
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const n = parseNumber(spools)
  const grams = Math.round(n * Number(filament.spool_g) * 100) / 100

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    const c = parseNumber(cost)
    if (!(n > 0)) return setError('Informe quantos carretéis foram comprados.')
    if (Number.isNaN(c) || c < 0) return setError('Valor inválido.')
    setBusy(true)
    const { error } = await supabase.rpc('register_filament_purchase', {
      p_filament: filament.id, p_grams: grams, p_cost: c > 0 ? Math.round(c * 100) / 100 : null,
      p_supplier: supplier || null, p_date: date, p_to_cash: toCash, p_notes: notes || null,
    })
    setBusy(false)
    if (error) return setError(friendlyError(error))
    toast(toCash && c > 0 ? 'Compra registrada e lançada no fluxo de caixa.' : 'Compra registrada.'); onSaved()
  }

  return (
    <Modal onClose={onClose} busy={busy} onSubmit={submit}>
      <h2>Compra · {filamentName(filament)}</h2>
      <div className="form-grid">
        <label>Carretéis<input inputMode="decimal" value={spools} onChange={e => setSpools(e.target.value)} />
          {n > 0 && <span className="muted small">= {fmtGrams(grams)}</span>}</label>
        <label>Valor total pago (R$)<input inputMode="decimal" value={cost} onChange={e => setCost(e.target.value)} placeholder="0,00" /></label>
        <label>Data<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        <label>Fornecedor<select value={supplier} onChange={e => setSupplier(e.target.value)}>
          <option value="">Nenhum</option>{suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      </div>
      <label>Observações<input value={notes} onChange={e => setNotes(e.target.value)} /></label>
      <label className="check"><input type="checkbox" checked={toCash} onChange={e => setToCash(e.target.checked)} /> Lançar o valor como despesa no fluxo de caixa</label>
      {error && <div className="alert error">{error}</div>}
      <div className="modal-actions">
        <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Registrar compra'}</button>
      </div>
    </Modal>
  )
}

function AdjustForm({ filament, onClose, onSaved }: { filament: FilamentV; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const [mode, setMode] = useState<'real' | 'uso'>('real')
  const [sealed, setSealed] = useState(String(filament.sealed))
  const [openG, setOpenG] = useState(String(Number(filament.open_g)).replace('.', ','))
  const [value, setValue] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const stock = Number(filament.stock_g)
  const nSealed = parseNumber(sealed), nOpen = parseNumber(openG), used = parseNumber(value)
  const newTotal = nSealed * Number(filament.spool_g) + nOpen

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    let error: unknown
    if (mode === 'real') {
      if (!Number.isInteger(nSealed) || nSealed < 0) return setError('Carretéis fechados: informe um número inteiro.')
      if (Number.isNaN(nOpen) || nOpen < 0) return setError('Informe quantos gramas tem no carretel aberto.')
      setBusy(true)
      ;({ error } = await supabase.rpc('set_filament_count', { p_filament: filament.id, p_sealed: nSealed, p_open_g: Math.round(nOpen * 100) / 100, p_notes: notes.trim() || null }))
    } else {
      if (!value.trim() || !(used > 0)) return setError('Informe quantos gramas foram usados.')
      setBusy(true)
      ;({ error } = await supabase.from('filament_moves').insert({ filament_id: filament.id, kind: 'consumo', grams: -Math.round(used * 100) / 100, notes: notes.trim() || 'Uso avulso' }))
    }
    setBusy(false)
    if (error) return setError(friendlyError(error))
    toast('Estoque ajustado.'); onSaved()
  }

  return (
    <Modal onClose={onClose} busy={busy} onSubmit={submit}>
      <h2>Ajustar · {filamentName(filament)}</h2>
      <p className="muted">No sistema: <strong>{fmtGrams(stock)}</strong> ({spoolSplit(filament)})</p>
      <nav className="chips">
        <button type="button" className={`chip ${mode === 'real' ? 'active' : ''}`} onClick={() => setMode('real')}>Conferir fechados e aberto</button>
        <button type="button" className={`chip ${mode === 'uso' ? 'active' : ''}`} onClick={() => setMode('uso')}>Registrar uso avulso</button>
      </nav>
      {mode === 'real' ? <>
        <div className="form-grid">
          <label>Carretéis fechados<input inputMode="numeric" value={sealed} onChange={e => setSealed(e.target.value)} autoFocus /></label>
          <label>No carretel aberto (g)<input inputMode="decimal" value={openG} onChange={e => setOpenG(e.target.value)} /></label>
        </div>
        <span className="muted small">Carretel aberto: pese e desconte o peso do carretel vazio. Se tiver mais de um aberto, some os gramas.
          {!Number.isNaN(newTotal) ? ` Total: ${fmtGrams(newTotal)}.` : ''}</span>
      </> : <label>Quanto foi usado (g)
        <input inputMode="decimal" value={value} onChange={e => setValue(e.target.value)} autoFocus />
        <span className="muted small">Ex.: teste, peça que falhou, brinde, impressão da Kobra X.</span></label>}
      <label>Motivo<input value={notes} onChange={e => setNotes(e.target.value)} /></label>
      {error && <div className="alert error">{error}</div>}
      <div className="modal-actions">
        <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button>
      </div>
    </Modal>
  )
}

/** "1 fechado + 900 g no aberto" */
function spoolSplit(f: FilamentV) {
  const sealed = Number(f.sealed), open = Number(f.open_g)
  const parts = []
  if (sealed > 0) parts.push(`${sealed} ${sealed === 1 ? 'carretel fechado' : 'carretéis fechados'}`)
  if (open !== 0 || sealed === 0) parts.push(`${fmtGrams(open)} no aberto`)
  return parts.join(' + ')
}

const MOVE_LABEL: Record<FilamentMove['kind'], string> = { compra: 'Compra', consumo: 'Consumo', ajuste: 'Ajuste' }

function History({ filament, suppliers, onClose }: { filament: FilamentV; suppliers: Supplier[]; onClose: () => void }) {
  const toast = useToast()
  const [moves, setMoves] = useState<(FilamentMove & { orders: { number: number } | null })[] | null>(null)
  async function load() {
    const { data, error } = await supabase.from('filament_moves').select('*, orders(number)').eq('filament_id', filament.id)
      .order('occurred_on', { ascending: false }).order('created_at', { ascending: false }).limit(200)
    if (error) { toast(friendlyError(error), 'error'); return setMoves([]) }
    setMoves(data as never)
  }
  useEffect(() => { load() }, [])
  async function remove(m: FilamentMove) {
    const extra = m.cash_entry_id ? ' A despesa lançada no fluxo de caixa junto com a compra também será removida.' : ''
    if (!confirm(`Excluir este lançamento de ${fmtGrams(m.grams)}?${extra}`)) return
    const { error } = await supabase.from('filament_moves').delete().eq('id', m.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Lançamento excluído.'); load()
  }
  return (
    <Modal onClose={onClose} narrow={false}>
      <h2>Histórico · {filamentName(filament)}</h2>
      {!moves && <p className="muted">Carregando...</p>}
      {moves && moves.length === 0 && <p className="muted">Nenhuma movimentação.</p>}
      {moves && moves.length > 0 && <div className="table-wrap"><table className="table">
        <thead><tr><th>Data</th><th>Tipo</th><th>Detalhe</th><th className="r">Quantidade</th><th></th></tr></thead>
        <tbody>{moves.map(m => (
          <tr key={m.id}><td>{fmtDate(m.occurred_on)}</td><td>{MOVE_LABEL[m.kind]}</td>
            <td className="muted small">
              {m.order_id && m.orders ? <Link to={`/gestor/pedidos/${m.order_id}`}>Pedido nº {m.orders.number}</Link> : m.notes}
              {m.cost ? ` · ${money(m.cost)}` : ''}{m.supplier_id ? ` · ${suppliers.find(s => s.id === m.supplier_id)?.name ?? ''}` : ''}
            </td>
            <td className={`r ${Number(m.grams) < 0 ? 'txt-red' : 'txt-green'}`}>{Number(m.grams) > 0 ? '+' : ''}{fmtGrams(m.grams)}</td>
            <td className="r">{m.order_id ? <span className="muted small">no pedido</span> : <button className="link danger" onClick={() => remove(m)}>Excluir</button>}</td></tr>
        ))}</tbody>
      </table></div>}
      <div className="modal-actions"><button className="btn btn-outline" onClick={onClose}>Fechar</button></div>
    </Modal>
  )
}
