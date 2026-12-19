import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { WeeklyReport as Report } from '../lib/types'
import { money } from '../lib/format'
import { fmtGrams } from '../lib/filaments'
import { fmtQty } from '../lib/parts'
import { fmtDate, today } from '../lib/labels'
import { StatusBadge } from '../components/StatusBadge'
import { useToast } from '../components/Toast'
import { fmtHours } from './OrderProfit'

const addDays = (d: string, n: number) => {
  const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10)
}
const ddmm = (d: string) => fmtDate(d).slice(0, 5)

function variation(now: number, prev: number) {
  if (prev <= 0) return null
  const v = Math.round((now - prev) / prev * 100)
  return `${v > 0 ? '+' : ''}${v}% que a semana anterior`
}

/** Texto curto para mandar no WhatsApp ou guardar. */
function summary(r: Report) {
  const s = r.sales, f = r.filament, rc = r.receivables
  const lines = [
    `*Relatório da semana ${ddmm(r.start)} a ${ddmm(r.end)}*`,
    '',
    `Vendas: ${money(s.total)} em ${s.orders} pedido(s)`,
    `Recebido: ${money(s.received)}`,
    `Lucro dos pedidos: ${money(s.profit)}`,
  ]
  if (r.top_products.length) {
    lines.push('', '*Mais vendidos*')
    r.top_products.slice(0, 5).forEach((p, i) => lines.push(`${i + 1}. ${p.name}: ${fmtQty(p.qty)} un. (${money(p.revenue)})`))
  }
  lines.push('', '*Filamento*', `Gasto: ${fmtGrams(f.grams)} em ${f.prints} impressão(ões)`)
  if (f.failed > 0) lines.push(`Falhas: ${f.failed} (${fmtGrams(f.failed_grams)}, ${money(f.failed_cost)})`)
  lines.push('', '*A receber hoje*', `${money(rc.total)} de ${rc.orders} pedido(s)${rc.overdue_orders ? `, ${money(rc.overdue_total)} atrasado` : ''}`)
  return lines.join('\n')
}

export default function WeeklyReport() {
  const toast = useToast()
  const [day, setDay] = useState(today())
  const [r, setR] = useState<Report | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setLoading(true)
    supabase.rpc('weekly_report', { p_day: day }).then(({ data, error }) => {
      setLoading(false)
      if (error) { toast(friendlyError(error), 'error'); return }
      setR(data as Report)
    })
  }, [day])

  if (!r) return <p className="muted">{loading ? 'Carregando...' : 'Não foi possível carregar o relatório.'}</p>
  const s = r.sales, f = r.filament, rc = r.receivables
  const isCurrent = r.start <= today() && today() <= r.end
  const maxG = Math.max(1, ...f.by_filament.map(x => Number(x.grams)))
  const maxQ = Math.max(1, ...r.top_products.map(x => Number(x.qty)))
  const varSales = variation(Number(s.total), Number(s.prev_total))

  async function copy() {
    try { await navigator.clipboard.writeText(summary(r!)); toast('Resumo copiado. Cole no WhatsApp ou onde quiser.') }
    catch { toast('Não consegui copiar. Selecione o texto e copie à mão.', 'error') }
  }

  return (
    <section>
      <div className="page-head"><h1>Relatório semanal</h1>
        <div className="row-actions wrap no-print">
          <button className="btn btn-outline" onClick={copy}>Copiar resumo</button>
          <button className="btn btn-outline" onClick={() => window.print()}>Imprimir / PDF</button>
        </div></div>

      <div className="report-week no-print" style={{ marginBottom: 16 }}>
        <button className="btn btn-outline" onClick={() => setDay(addDays(r.start, -7))}>← Semana anterior</button>
        <strong>{fmtDate(r.start)} a {fmtDate(r.end)}</strong>
        <button className="btn btn-outline" disabled={isCurrent} onClick={() => setDay(addDays(r.start, 7))}>Próxima semana →</button>
        {!isCurrent && <button className="btn btn-outline" onClick={() => setDay(today())}>Esta semana</button>}
      </div>
      <p className="muted small">Segunda a domingo{isCurrent ? ' (semana em andamento)' : ''}. Vendas = pedidos criados na semana.</p>

      <h2 className="section-title">Vendas</h2>
      <div className="cards-4">
        <div className="stat"><span>Vendido</span><strong>{money(s.total)}</strong><span>{s.orders} pedido(s) · {fmtQty(s.items)} peça(s){varSales ? ` · ${varSales}` : ''}</span></div>
        <Link to="/gestor/recebimentos" className="stat clickable"><span>Recebido na semana</span><strong className="txt-green">{money(s.received)}</strong></Link>
        <div className="stat"><span>Custo de produção</span><strong>{money(s.cost)}</strong>{(Number(s.fees) > 0 || Number(s.tax) > 0) && <span>+ tarifas {money(s.fees)} · imposto {money(s.tax)}</span>}</div>
        <div className="stat"><span>Lucro dos pedidos</span><strong className={Number(s.profit) < 0 ? 'txt-red' : 'txt-green'}>{money(s.profit)}</strong></div>
      </div>
      {s.orders > 0 && <p className="muted small">
        Custo: {s.real_orders} pedido(s) com custo real das impressoras, {s.estimated_orders} estimado(s) pela Precificação
        {s.no_cost_orders > 0 ? `, ${s.no_cost_orders} sem custo (o lucro deles fica fora da soma)` : ''}.</p>}

      <div className="two-col">
        <div>
          <h2 className="section-title">Mais vendidos</h2>
          {r.top_products.length === 0 ? <p className="muted">Nenhuma venda nesta semana.</p> :
            <div className="panel bar-list">{r.top_products.map(p => (
              <div key={p.name} className="bar-row">
                <span>{p.name}</span>
                <div className="bar-track"><div className="bar-fill" style={{ width: `${Number(p.qty) / maxQ * 100}%` }} /></div>
                <span className="small"><strong>{fmtQty(p.qty)} un.</strong> · {money(p.revenue)}</span>
              </div>))}</div>}
        </div>
        <div>
          <h2 className="section-title">Contas a receber <span className="muted small">(hoje)</span></h2>
          <div className="cards-3" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
            <Link to="/gestor/recebimentos" className="stat clickable"><span>A receber</span><strong className="txt-red">{money(rc.total)}</strong><span>{rc.orders} pedido(s)</span></Link>
            <div className="stat"><span>Prazo vencido</span><strong className={rc.overdue_orders ? 'txt-red' : ''}>{money(rc.overdue_total)}</strong><span>{rc.overdue_orders} pedido(s)</span></div>
          </div>
          {rc.customers.length > 0 && <div className="admin-list">{rc.customers.map(c => (
            <Link key={c.id} to={`/gestor/clientes/${c.id}`} className="admin-row clickable">
              <div className="grow"><strong>{c.name}</strong><div className="muted small">{c.orders} pedido(s)</div></div>
              <span className="status st-red">{money(c.total)}</span></Link>))}</div>}
        </div>
      </div>

      <h2 className="section-title">Filamento gasto</h2>
      {f.prints === 0 ? <p className="muted">Nenhuma impressão terminou nesta semana{isCurrent ? ' até agora' : ''}. O gasto vem do histórico de <Link to="/gestor/impressoras">Impressoras</Link>.</p> : <>
        <div className="cards-4">
          <div className="stat"><span>Filamento</span><strong>{fmtGrams(f.grams)}</strong><span>{f.prints} impressão(ões)</span></div>
          <div className="stat"><span>Falhas</span><strong className={f.failed ? 'txt-red' : ''}>{fmtGrams(f.failed_grams)}</strong>
            <span>{f.failed} impressão(ões){Number(f.grams) > 0 && f.failed ? ` · ${Math.round(Number(f.failed_grams) / Number(f.grams) * 100)}% do filamento` : ''}</span></div>
          <div className="stat"><span>Tempo de impressora</span><strong>{fmtHours(f.hours)}</strong></div>
          <div className="stat"><span>Custo das impressões</span><strong>{money(f.cost)}</strong>{f.failed ? <span>falhas: {money(f.failed_cost)}</span> : null}</div>
        </div>
        <div className="panel bar-list">{f.by_filament.map(x => (
          <div key={x.name} className="bar-row">
            <span>{x.name}</span>
            <div className="bar-track" title={Number(x.failed_grams) > 0 ? `${fmtGrams(x.failed_grams)} em falhas` : undefined}>
              <div className="bar-fill" style={{ width: `${(Number(x.grams) - Number(x.failed_grams)) / maxG * 100}%` }} />
              <div className="bar-fill fail" style={{ width: `${Number(x.failed_grams) / maxG * 100}%` }} />
            </div>
            <span className="small"><strong>{fmtGrams(x.grams)}</strong>{Number(x.failed_grams) > 0 ? <span className="txt-red"> · falhas {fmtGrams(x.failed_grams)}</span> : ''}</span>
          </div>))}
          <p className="muted small" style={{ margin: 0 }}>Azul: peças boas · vermelho: falhas.</p>
        </div>
        {f.unlinked_prints > 0 && <p className="muted small">{f.unlinked_prints} impressão(ões) da semana não estão ligadas a nenhum pedido (estoque, testes ou faltou ligar). Ligue em <Link to="/gestor/impressoras">Impressoras</Link> › “Custo para pedido” para entrarem no lucro.</p>}
        {(f.missing_price || !r.hour_cost) && <div className="alert warn small">
          {f.missing_price ? 'Há filamento sem preço (conta como R$ 0). ' : ''}{!r.hour_cost ? 'O tempo de impressora está valendo R$ 0. ' : ''}
          Preencha em <Link to="/gestor/configuracoes">Configurações</Link> (preço do filamento por kg, energia e impressora) ou o valor nas compras de filamento.</div>}
      </>}
      {Number(f.bought_g) > 0 && <p className="small">Comprado na semana: {fmtGrams(f.bought_g)}{Number(f.bought_cost) > 0 ? ` por ${money(f.bought_cost)}` : ''}.</p>}

      <h2 className="section-title">Pedidos da semana</h2>
      {r.orders.length === 0 ? <p className="muted">Nenhum pedido criado nesta semana.</p> :
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Pedido</th><th>Cliente</th><th>Status</th><th className="r">Total</th><th className="r">Custo</th><th className="r">Lucro</th></tr></thead>
          <tbody>{r.orders.map(o => (
            <tr key={o.id}><td><Link to={`/gestor/pedidos/${o.id}`}>nº {o.number}</Link></td><td>{o.customer}</td><td><StatusBadge status={o.status} /></td>
              <td className="r">{money(o.total)}</td>
              <td className="r">{o.cost === null ? <span className="muted">sem custo</span> : <>{money(o.cost)} <span className="muted small">{o.cost_kind}</span></>}</td>
              <td className={`r ${o.profit !== null && Number(o.profit) < 0 ? 'txt-red' : ''}`}>{o.profit === null ? '—' : money(o.profit)}</td></tr>))}</tbody>
        </table></div>}
    </section>
  )
}
