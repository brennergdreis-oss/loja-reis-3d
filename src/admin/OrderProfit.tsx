import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { OrderPrintCost, OrderProfit as Profit } from '../lib/types'
import { money } from '../lib/format'
import { fmtGrams } from '../lib/filaments'
import { fmtDateTime } from '../lib/labels'
import { useToast } from '../components/Toast'

export const fmtHours = (h: number | string) => {
  const m = Math.round(Number(h) * 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
}
const pct = (part: number, total: number) => total > 0 ? ` (${Math.round(part / total * 100)}%)` : ''

/** Lucro do pedido: real pelas impressões ligadas (falhas incluídas) ou estimado pela Precificação. */
export function OrderProfit({ orderId, reloadKey }: { orderId: string; reloadKey: string }) {
  const toast = useToast()
  const [p, setP] = useState<Profit | null>(null)
  const [prints, setPrints] = useState<OrderPrintCost[]>([])
  const [hourCost, setHourCost] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)

  async function load() {
    const [a, b, h] = await Promise.all([
      supabase.from('order_profit_v').select('*').eq('order_id', orderId).maybeSingle(),
      supabase.from('order_print_costs').select('*').eq('order_id', orderId).order('ended_at'),
      supabase.rpc('printer_hour_cost'),
    ])
    if (a.error) return toast(friendlyError(a.error), 'error')
    setP(a.data as Profit | null); if (!b.error) setPrints(b.data as OrderPrintCost[]); if (!h.error) setHourCost(h.data === null ? null : Number(h.data))
  }
  useEffect(() => { load() }, [orderId, reloadKey])

  async function unlink(c: OrderPrintCost) {
    if (!confirm(`Tirar a impressão "${c.title || 'sem nome'}" do custo deste pedido?`)) return
    const { error } = await supabase.from('order_print_jobs').delete().eq('id', c.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Impressão retirada do custo.'); load()
  }

  if (!p) return null
  const total = Number(p.total)
  const real = p.prints > 0
  const cost = real ? Number(p.real_cost) : p.estimated_cost
  const profit = real ? p.real_profit : p.estimated_profit
  const fee = Number(p.fee), tax = Number(p.tax)

  return (
    <div className="panel">
      <div className="section-head" style={{ marginTop: 0 }}>
        <h3 style={{ margin: 0 }}>Lucro do pedido {real ? <span className="tag tag-green" style={{ cursor: 'default' }}>real</span> : cost !== null ? <span className="tag tag-muted" style={{ cursor: 'default' }}>estimado</span> : null}</h3>
        <button className="btn btn-outline" onClick={() => setAdding(true)}>+ Ligar impressão</button>
      </div>
      <div className="cards-3">
        <div className="stat"><span>Total do pedido</span><strong>{money(total)}</strong></div>
        <div className="stat"><span>{real ? 'Custo das impressões' : 'Custo estimado'}</span><strong>{cost === null ? '—' : money(cost)}</strong></div>
        <div className="stat"><span>Lucro{profit !== null ? pct(Number(profit), total) : ''}</span>
          <strong className={profit !== null && Number(profit) < 0 ? 'txt-red' : 'txt-green'}>{profit === null ? '—' : money(profit)}</strong></div>
      </div>
      {real ? <>
        <div className="kv"><span>Filamento</span>{fmtGrams(p.grams)} · {money(p.filament_cost)}</div>
        <div className="kv"><span>Tempo de impressora</span>{fmtHours(p.hours)} · {money(p.machine_cost)}</div>
        {p.failed_prints > 0 && <div className="kv"><span>Falhas (já incluídas)</span><span className="txt-red">{p.failed_prints} impressão(ões) · {fmtGrams(p.failed_grams)} · {money(p.failed_cost)}</span></div>}
      </> : <p className="muted small">
        {cost !== null ? 'Pela Precificação dos produtos. ' : 'Nenhum produto deste pedido tem cálculo salvo em Precificação. '}
        O lucro real aparece quando uma impressão é ligada ao pedido (em Impressoras, “Ligar a pedido”, ou aqui em “+ Ligar impressão”).</p>}
      {!real && p.items_without_cost > 0 && cost !== null && <p className="muted small">{p.items_without_cost} item(ns) sem cálculo em Precificação ficaram fora da estimativa.</p>}
      {fee > 0 && <div className="kv"><span>Tarifa da plataforma</span>{money(fee)}</div>}
      {tax > 0 && <div className="kv"><span>Imposto</span>{money(tax)}</div>}
      {real && p.missing_price && <div className="alert warn small">Algum filamento está sem preço: cadastre o valor nas compras (Filamentos) ou o “Preço do filamento (R$/kg)” em <Link to="/gestor/configuracoes">Configurações</Link>. Até lá esse filamento conta como R$ 0.</div>}
      {real && !hourCost && <div className="alert warn small">O tempo de impressora está valendo R$ 0. Preencha consumo, energia, valor e vida útil da impressora em <Link to="/gestor/configuracoes">Configurações</Link>.</div>}

      {prints.length > 0 && <div className="table-wrap" style={{ marginTop: 10 }}><table className="table">
        <thead><tr><th>Impressão</th><th>Parte</th><th className="r">Filamento</th><th className="r">Tempo</th><th className="r">Custo</th><th></th></tr></thead>
        <tbody>{prints.map(c => (
          <tr key={c.id}>
            <td>{c.title || 'Sem nome'} {c.status === 'falhou' && <span className="tag tag-red" style={{ cursor: 'default' }}>Falhou</span>}
              <div className="muted small">{c.printer_name ?? 'Impressora'}{c.ended_at ? ` · ${fmtDateTime(c.ended_at)}` : ''}{Number(c.share) < 1 ? ` · ${Math.round(Number(c.share) * 100)}% da mesa` : ''}</div></td>
            <td className="muted">{c.label ?? 'Pedido inteiro'}</td>
            <td className="r">{fmtGrams(c.grams)}</td><td className="r">{fmtHours(c.hours)}</td><td className="r">{money(c.cost)}</td>
            <td className="r"><button className="link danger" onClick={() => unlink(c)}>Tirar</button></td>
          </tr>))}</tbody>
      </table></div>}
      {adding && <AddPrintDialog orderId={orderId} linked={prints.map(c => c.print_job_id)} onClose={() => setAdding(false)}
        onSaved={() => { setAdding(false); toast('Impressão ligada ao custo do pedido.'); load() }} />}
    </div>
  )
}

interface JobCost { id: string; title: string | null; printer_name: string | null; status: 'concluida' | 'falhou'; ended_at: string | null; grams: number; cost: number }

/** Liga ao pedido uma impressão já terminada (ex.: uma falha ou uma impressão feita antes de ligar). */
function AddPrintDialog({ orderId, linked, onClose, onSaved }: { orderId: string; linked: string[]; onClose: () => void; onSaved: () => void }) {
  const [jobs, setJobs] = useState<JobCost[] | null>(null)
  const [jobId, setJobId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    supabase.from('print_job_costs').select('id, title, printer_name, status, ended_at, grams, cost')
      .order('ended_at', { ascending: false, nullsFirst: false }).limit(60)
      .then(({ data, error }) => {
        if (error) { setError(friendlyError(error)); setJobs([]); return }
        setJobs((data as JobCost[]).filter(j => !linked.includes(j.id)))
      })
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    if (!jobId) return setError('Escolha a impressão.')
    setBusy(true)
    const { error } = await supabase.from('order_print_jobs').insert({ order_id: orderId, print_job_id: jobId })
    setBusy(false)
    if (error) return setError(friendlyError(error))
    onSaved()
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="modal narrow" onSubmit={submit}>
        <h2>Ligar impressão ao custo</h2>
        <p className="muted small">Use para impressões já terminadas que foram deste pedido, inclusive as que falharam. Isso só entra no custo; o andamento das partes não muda.</p>
        {!jobs ? <p className="muted">Carregando...</p> : jobs.length === 0 ? <p className="muted">Nenhuma impressão terminada para ligar.</p> :
          <label>Impressão
            <select value={jobId} onChange={e => setJobId(e.target.value)}>
              <option value="">Escolha...</option>
              {jobs.map(j => <option key={j.id} value={j.id}>{j.ended_at ? fmtDateTime(j.ended_at) : ''} · {j.title || 'Sem nome'} · {j.printer_name ?? 'Impressora'}{j.status === 'falhou' ? ' · FALHOU' : ''} · {fmtGrams(j.grams)} · {money(j.cost)}</option>)}
            </select></label>}
        <p className="muted small">Se a mesma impressão tiver peças de outros pedidos, o custo é dividido entre eles.</p>
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy || !jobId}>{busy ? 'Salvando...' : 'Ligar'}</button>
        </div>
      </form>
    </div>
  )
}
