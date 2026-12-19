import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { FilamentV, OrderPart, PartStatus } from '../lib/types'
import { fmtDateTime } from '../lib/labels'
import { parseNumber } from '../lib/format'
import { filamentName } from '../lib/filaments'
import { PART_STATUS, fmtQty, loadLinkableJobs, loadPrinterNames, type JobOption } from '../lib/parts'
import { useToast } from '../components/Toast'

/**
 * Andamento da produção de um pedido, parte por parte (ex.: Papai Noel: branca, vermelha, preta, pele).
 * Clique numa parte para dizer que está imprimindo (e em qual impressora) ou que ficou pronta.
 */
export function OrderParts({ orderId, reloadKey, compact, onChanged, onAllReady }: {
  orderId: string; reloadKey?: string; compact?: boolean
  onChanged?: () => void; onAllReady?: () => void
}) {
  const toast = useToast()
  const [parts, setParts] = useState<OrderPart[] | null>(null)
  const [filaments, setFilaments] = useState<FilamentV[]>([])
  const [editing, setEditing] = useState<{ part: OrderPart; status: PartStatus } | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    const [p, f] = await Promise.all([
      supabase.from('order_parts').select('*').eq('order_id', orderId).order('position').order('created_at'),
      supabase.from('filaments_v').select('id, brand, material, color'),
    ])
    if (p.error) { setParts([]); return }
    setParts(p.data as OrderPart[])
    if (!f.error) setFilaments(f.data as FilamentV[])
  }
  useEffect(() => { load() }, [orderId, reloadKey])

  if (!parts) return null
  const changed = () => { load(); onChanged?.() }

  async function markReady(p: OrderPart) {
    setBusy(true)
    const { error } = await supabase.from('order_parts').update({ status: 'pronta' }).eq('id', p.id)
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    toast(`${p.name}: pronta.`); changed()
  }

  async function addLoose(itemName: string) {
    const name = prompt(`Nome da parte a acrescentar em "${itemName}" (ex.: Base, Tampa, Parte branca):`)
    if (!name?.trim()) return
    const qty = parts!.find(x => x.item_name === itemName)?.quantity ?? 1
    const { error } = await supabase.from('order_parts').insert({
      order_id: orderId, auto: false, item_key: 'avulsa', item_name: itemName, name: name.trim(), quantity: qty,
      position: Math.max(0, ...parts!.filter(x => x.item_name === itemName).map(x => x.position)) + 1,
    })
    if (error) return toast(friendlyError(error), 'error')
    toast('Parte acrescentada neste pedido.'); changed()
  }

  const groups: { name: string; parts: OrderPart[] }[] = []
  for (const p of parts) {
    const g = groups.find(x => x.name === p.item_name)
    if (g) g.parts.push(p); else groups.push({ name: p.item_name, parts: [p] })
  }
  const ready = parts.filter(p => p.status === 'pronta').length
  const pct = parts.length ? Math.round(ready / parts.length * 100) : 0
  const fil = (id: string | null) => { const f = filaments.find(x => x.id === id); return f ? filamentName(f) : null }

  return (
    <div className={`order-parts ${compact ? 'compact' : ''}`}>
      {!compact && <h2 className="section-title">Produção</h2>}
      {parts.length === 0 ? <p className="muted">Sem itens para produzir.</p> : <>
        <div className="parts-progress" title={`${ready} de ${parts.length} partes prontas`}>
          <div className="bar"><span style={{ width: `${pct}%` }} /></div>
          <span className="small"><strong>{ready} de {parts.length}</strong> {parts.length === 1 ? 'parte pronta' : 'partes prontas'}</span>
        </div>
        {groups.map(g => (
          <div key={g.name} className="parts-group">
            <div className="parts-group-head">
              <strong>{g.name}</strong> <span className="muted small">· {fmtQty(g.parts[0].quantity)} un.</span>
              {g.parts.length === 1 && !g.parts[0].part_id && g.parts[0].auto && g.parts[0].product_id &&
                <span className="muted small"> · peça única (cadastre as partes no <Link to="/gestor/produtos">produto</Link> se for impressa em etapas)</span>}
              <button className="link small" onClick={() => addLoose(g.name)}>+ parte</button>
            </div>
            <div className="parts-grid">
              {g.parts.map(p => {
                const st = PART_STATUS[p.status]
                const multi = Number(p.quantity) > 1
                return (
                  <div key={p.id} className={`part-card ${st.cls}`}>
                    <button className="part-main" disabled={busy} onClick={() => setEditing({ part: p, status: p.status === 'pendente' ? 'imprimindo' : p.status })}
                      title="Clique para mudar a situação desta parte">
                      <span className="part-name">{p.name}</span>
                      <span className="part-status">{st.label}{multi && p.status !== 'pronta' ? ` · ${fmtQty(p.done_qty)}/${fmtQty(p.quantity)} prontas` : ''}</span>
                      {p.status === 'imprimindo' && <span className="part-info">{p.printer_name ?? 'impressora?'}{p.job_qty && multi ? ` · ${fmtQty(p.job_qty)} un. nesta impressão` : ''}{p.started_at ? ` · desde ${fmtDateTime(p.started_at)}` : ''}</span>}
                      {p.status === 'pronta' && p.finished_at && <span className="part-info">{fmtDateTime(p.finished_at)}</span>}
                      {!compact && fil(p.filament_id) && <span className="part-info">{fil(p.filament_id)}</span>}
                      {p.notes && <span className="part-info part-notes">{p.notes}</span>}
                    </button>
                    {p.status === 'imprimindo' && <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => markReady(p)}>✓ Pronta</button>}
                  </div>)
              })}
            </div>
          </div>
        ))}
        {ready === parts.length && onAllReady && (
          <div className="panel highlight" style={{ marginTop: 10 }}>
            <strong>Todas as partes estão prontas.</strong>
            <div className="row-actions wrap" style={{ marginTop: 8 }}><button className="btn btn-primary" onClick={onAllReady}>Marcar pedido como Concluído</button></div>
          </div>)}
      </>}
      {editing && <PartDialog part={editing.part} initialStatus={editing.status} onClose={() => setEditing(null)}
        onSaved={msg => { setEditing(null); toast(msg); changed() }} />}
    </div>
  )
}

function PartDialog({ part, initialStatus, onClose, onSaved }: {
  part: OrderPart; initialStatus: PartStatus; onClose: () => void; onSaved: (msg: string) => void
}) {
  const multi = Number(part.quantity) > 1
  const [status, setStatus] = useState<PartStatus>(initialStatus)
  const [printer, setPrinter] = useState(part.printer_name ?? '')
  const [printers, setPrinters] = useState<string[]>([])
  const [jobs, setJobs] = useState<JobOption[]>([])
  const [jobId, setJobId] = useState(part.print_job_id ?? '')
  const [done, setDone] = useState(part.status === 'pronta' ? '0' : fmtQty(part.done_qty))
  const left = Number(part.quantity) - (multi ? (parseNumber(done) || 0) : 0)
  const [jobQty, setJobQty] = useState(fmtQty(part.job_qty ?? (part.status === 'pronta' ? part.quantity : Number(part.quantity) - Number(part.done_qty))))
  const [notes, setNotes] = useState(part.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    loadPrinterNames().then(n => { setPrinters(n); if (!part.printer_name && n.length) setPrinter(p => p || n[0]) })
    loadLinkableJobs().then(setJobs)
  }, [])

  const jobsShown = jobs.filter(j => !printer || !j.printer_name || j.printer_name.toLowerCase() === printer.toLowerCase() || j.id === jobId)

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    const row: Record<string, unknown> = { status, notes: notes.trim() || null }
    if (status === 'imprimindo') {
      if (!printer) return setError('Escolha a impressora.')
      row.printer_name = printer
      const q = multi ? parseNumber(jobQty) : left
      if (jobId && multi && !(q > 0 && q <= left)) return setError(`Informe quantas unidades estão nesta impressão (1 a ${fmtQty(left)}).`)
      row.print_job_id = jobId || null
      row.job_qty = jobId ? q : null
    }
    if (multi && status !== 'pronta') {
      const d = parseNumber(done)
      if (!(d >= 0 && d < Number(part.quantity))) return setError(`Unidades prontas: de 0 a ${fmtQty(Number(part.quantity) - 1)} (todas = marque “Pronta”).`)
      row.done_qty = d
    }
    setBusy(true)
    const { error } = await supabase.from('order_parts').update(row).eq('id', part.id)
    setBusy(false)
    if (error) return setError(friendlyError(error))
    onSaved(status === 'imprimindo' ? `${part.name}: imprimindo na ${printer}.` : status === 'pronta' ? `${part.name}: pronta.` : `${part.name}: aguardando.`)
  }

  async function remove() {
    if (!confirm(`Excluir a parte "${part.name}" deste pedido?`)) return
    setBusy(true)
    const { error } = await supabase.from('order_parts').delete().eq('id', part.id)
    setBusy(false)
    if (error) return setError(friendlyError(error))
    onSaved('Parte excluída.')
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="modal narrow" onSubmit={submit}>
        <h2>{part.item_name} · {part.name}</h2>
        {multi && <p className="muted small">{fmtQty(part.quantity)} unidades no pedido · {fmtQty(part.done_qty)} prontas.</p>}
        <div className="status-picker">
          {(Object.keys(PART_STATUS) as PartStatus[]).map(s => (
            <button type="button" key={s} className={`status-btn ${PART_STATUS[s].cls} ${status === s ? 'current' : ''}`} onClick={() => setStatus(s)}>{PART_STATUS[s].label}</button>))}
        </div>
        {status === 'imprimindo' && <>
          <label>Impressora
            <select value={printer} onChange={e => { setPrinter(e.target.value); setJobId('') }}>
              {printers.map(n => <option key={n} value={n}>{n}</option>)}
            </select></label>
          <label>Impressão (opcional)
            <select value={jobId} onChange={e => { setJobId(e.target.value); const j = jobs.find(x => x.id === e.target.value); if (j?.printer_name) setPrinter(printers.find(n => n.toLowerCase() === j.printer_name!.toLowerCase()) ?? j.printer_name) }}>
              <option value="">Não ligar</option>
              {jobsShown.map(j => <option key={j.id} value={j.id}>{j.title || 'Sem nome'} · {j.printer_name ?? ''} · {j.started_at ? fmtDateTime(j.started_at) : ''}{j.status === 'concluida' ? ' (já terminou)' : j.status === 'a_confirmar' ? ' (a confirmar)' : ''}</option>)}
            </select></label>
          <p className="muted small">Ligando a impressão do menu Impressoras, a parte fica pronta sozinha quando a impressão terminar (e volta para aguardando se falhar).</p>
          {multi && jobId && <label>Unidades nesta impressão<input inputMode="decimal" value={jobQty} onChange={e => setJobQty(e.target.value)} /></label>}
        </>}
        {multi && status !== 'pronta' && <label>Unidades já prontas<input inputMode="decimal" value={done} onChange={e => setDone(e.target.value)} /></label>}
        <label>Observação<textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} /></label>
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          {!part.auto && <button type="button" className="btn btn-danger-outline" disabled={busy} onClick={remove} style={{ marginRight: 'auto' }}>Excluir parte</button>}
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button>
        </div>
      </form>
    </div>
  )
}
