import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { friendlyError } from '../lib/supabase'
import { money } from '../lib/format'
import { today } from '../lib/labels'
import { fmtQty } from '../lib/parts'
import { loadMugs, rankMugs, type MugItem, type MugProduct, type Ranking } from '../lib/ranking'
import { ProductImage } from '../components/ProductImage'
import { useToast } from '../components/Toast'

type Period = 'tudo' | 'mes' | 'anterior' | 'periodo'
const PERIODS: { key: Period; label: string }[] = [
  { key: 'tudo', label: 'Tudo' }, { key: 'mes', label: 'Este mês' }, { key: 'anterior', label: 'Mês passado' }, { key: 'periodo', label: 'Escolher datas' },
]
const mugs = (n: number) => `${fmtQty(n)} ${n === 1 ? 'caneca' : 'canecas'}`

/** Posição no ranking; clubes empatados dividem a mesma. */
const place = (r: Ranking, qty: number) => 1 + r.rows.filter(x => x.qty > qty).length

function range(period: Period, from: string, to: string): [string, string] {
  const monthStart = today().slice(0, 8) + '01'
  if (period === 'mes') return [monthStart, '']
  if (period === 'anterior') {
    const d = new Date(monthStart + 'T12:00:00'); d.setDate(0)
    const last = d.toLocaleDateString('sv-SE')
    return [last.slice(0, 8) + '01', last]
  }
  return period === 'periodo' ? [from, to] : ['', '']
}

function summary(r: Ranking, label: string) {
  const lines = [`*Ranking de canecas por clube (${label})*`, '', `Vendidas: ${mugs(r.sold)} (${money(r.revenue)})`]
  if (r.pending) lines.push(`Aguardando pagamento: ${mugs(r.pending)}`)
  lines.push('')
  r.rows.filter(x => x.qty > 0).forEach(x => lines.push(`${place(r, x.qty)}º ${x.club}: ${fmtQty(x.qty)}`))
  return lines.join('\n')
}

export default function MugRanking() {
  const toast = useToast()
  const [data, setData] = useState<{ products: MugProduct[]; items: MugItem[] } | null>(null)
  const [failed, setFailed] = useState(false)
  const [period, setPeriod] = useState<Period>('tudo')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')

  useEffect(() => {
    loadMugs().then(setData).catch(e => { setFailed(true); toast(friendlyError(e), 'error') })
  }, [])
  const r = useMemo(() => data && rankMugs(data.products, data.items, ...range(period, from, to)), [data, period, from, to])

  if (!r) return <p className="muted">{failed ? 'Não foi possível carregar o ranking.' : 'Carregando...'}</p>
  const sellers = r.rows.filter(x => x.qty > 0)
  const others = r.rows.filter(x => x.qty === 0)
  const max = Math.max(1, ...sellers.map(x => x.qty))
  const leaders = sellers.filter(x => x.qty === max)
  const label = PERIODS.find(p => p.key === period)!.label.toLowerCase()

  async function copy() {
    try { await navigator.clipboard.writeText(summary(r!, period === 'periodo' ? 'datas escolhidas' : label)); toast('Ranking copiado. Cole no WhatsApp ou onde quiser.') }
    catch { toast('Não consegui copiar. Selecione o texto e copie à mão.', 'error') }
  }

  return (
    <section>
      <div className="page-head"><h1>Ranking de canecas</h1>
        <div className="row-actions wrap no-print"><button className="btn btn-outline" onClick={copy} disabled={!r.sold}>Copiar ranking</button></div></div>

      <div className="chips no-print">{PERIODS.map(p => (
        <button key={p.key} className={`chip ${period === p.key ? 'active' : ''}`} aria-pressed={period === p.key} onClick={() => setPeriod(p.key)}>{p.label}</button>))}</div>
      {period === 'periodo' && <div className="form-grid no-print">
        <label>De<input type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} /></label>
        <label>Até<input type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} /></label></div>}

      <div className="cards-4">
        <div className="stat"><span>Canecas vendidas</span><strong>{fmtQty(r.sold)}</strong><span>{r.soldOrders} pedido(s)</span></div>
        <div className="stat"><span>Clube que mais sai</span><strong>{leaders.length ? leaders.map(x => x.club).join(', ') : '—'}</strong>
          {leaders.length > 0 && <span>{mugs(max)}{leaders.length > 1 ? ' cada' : ''}</span>}</div>
        <div className="stat"><span>Valor das canecas</span><strong>{money(r.revenue)}</strong><span>sem frete e descontos</span></div>
        <div className="stat"><span>Aguardando pagamento</span><strong>{fmtQty(r.pending)}</strong><span>ainda não conta como vendida</span></div>
      </div>

      <h2 className="section-title">Vendas por clube</h2>
      {sellers.length === 0 ? <p className="muted">Nenhuma caneca de clube vendida neste período.</p> :
        <ol className="panel rank-list">{sellers.map(x => (
          <li key={x.club} className="rank-row" title={`${x.club}: ${mugs(x.qty)}, ${money(x.revenue)}`}>
            <strong className="rank-pos">{place(r, x.qty)}º</strong>
            <ProductImage path={x.image} alt="" className="rank-photo" />
            <div className="grow">
              <div className="rank-line"><strong>{x.club}</strong><span><strong>{fmtQty(x.qty)}</strong> <span className="muted small">
                {Math.round(x.qty / r.sold * 100)}% · {money(x.revenue)}</span></span></div>
              <div className="bar-track"><div className="bar-fill" style={{ width: `${x.qty / max * 100}%` }} /></div>
              {x.pending > 0 && <div className="muted small">+ {fmtQty(x.pending)} aguardando pagamento</div>}
            </div>
          </li>))}</ol>}

      {others.length > 0 && <><h2 className="section-title">Sem venda no período</h2>
        <p className="muted">{others.map(x => x.pending ? `${x.club} (${fmtQty(x.pending)} aguardando pagamento)` : x.club).join(' · ')}</p></>}

      {r.unknown.length > 0 && <><h2 className="section-title">Canecas sem clube informado</h2>
        <p className="muted small">Entram no total, mas não no ranking. Abra o pedido, edite e escolha o clube.</p>
        <div className="admin-list">{r.unknown.map(i => (
          <Link key={i.id} to={`/gestor/pedidos/${i.orders.id}`} className="admin-row clickable">
            <div className="grow"><strong>nº {i.orders.number} · {i.name}</strong>{i.description && <div className="muted small">{i.description}</div>}</div>
            <span>{fmtQty(i.quantity)} un.</span></Link>))}</div></>}

      <p className="muted small">Conta como vendida a caneca de pedido que já recebeu pagamento ou que saiu de “Aguardando”. A data é a da criação do pedido.</p>
    </section>
  )
}
