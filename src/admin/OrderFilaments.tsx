import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { FilamentMove, FilamentV, OrderItem, OrderStatus, ProductFilament } from '../lib/types'
import { parseNumber } from '../lib/format'
import { filamentName, fmtGrams } from '../lib/filaments'
import { useToast } from '../components/Toast'

/** Filamento usado no pedido: baixado da ficha dos produtos quando o pedido entra em produção. */
export function OrderFilaments({ orderId, status, items, reloadKey }: { orderId: string; status: OrderStatus; items: OrderItem[]; reloadKey: string }) {
  const toast = useToast()
  const [moves, setMoves] = useState<FilamentMove[] | null>(null)
  const [filaments, setFilaments] = useState<FilamentV[]>([])
  const [recipes, setRecipes] = useState<ProductFilament[]>([])
  const [byPrinters, setByPrinters] = useState(false)
  const [add, setAdd] = useState({ filament_id: '', grams: '' })
  const [busy, setBusy] = useState(false)

  async function load() {
    const productIds = items.map(i => i.product_id).filter(Boolean) as string[]
    const [m, f, r, ps] = await Promise.all([
      supabase.from('filament_moves').select('*').eq('order_id', orderId).order('created_at'),
      supabase.from('filaments_v').select('*').order('brand').order('material').order('color'),
      productIds.length ? supabase.from('product_filaments').select('*').in('product_id', productIds) : Promise.resolve({ data: [], error: null }),
      supabase.from('printer_settings').select('stock_source').eq('id', 1).maybeSingle(),
    ])
    if (m.error || f.error) { setMoves([]); return }
    setMoves(m.data as FilamentMove[]); setFilaments(f.data as FilamentV[])
    setRecipes((r.data ?? []) as ProductFilament[])
    setByPrinters(ps.data?.stock_source === 'impressoras')
  }
  useEffect(() => { load() }, [orderId, reloadKey])

  // lembrete logo depois da baixa: algum filamento usado aqui ficou abaixo do mínimo?
  const lowUsed = filaments.filter(f => f.low && moves?.some(m => m.filament_id === f.id))
  useEffect(() => {
    if (lowUsed.length) toast(`Estoque baixo: ${lowUsed.map(filamentName).join(', ')}. Hora de comprar!`, 'error')
  }, [lowUsed.map(f => f.id).join()])

  if (!moves) return null
  if (filaments.length === 0) return (
    <><h2 className="section-title">Filamento usado</h2>
      <p className="muted">Cadastre seus filamentos em <Link to="/gestor/filamentos">Filamentos</Link> para o estoque ser baixado automaticamente pelos pedidos.</p></>
  )
  const name = (id: string) => { const f = filaments.find(x => x.id === id); return f ? filamentName(f) : '—' }
  const missing = items.filter(i => !i.product_id || !recipes.some(r => r.product_id === i.product_id))
  const consumed = moves.filter(m => m.kind === 'consumo')

  if (byPrinters && consumed.length === 0) {
    const est = new Map<string, number>()
    for (const i of items) for (const r of recipes.filter(x => x.product_id === i.product_id)) est.set(r.filament_id, (est.get(r.filament_id) ?? 0) + Number(i.quantity) * Number(r.grams))
    return (
      <>
        <h2 className="section-title">Filamento estimado</h2>
        <p className="muted small">O estoque é baixado pelas impressões das impressoras (veja em <Link to="/gestor/impressoras">Impressoras</Link>). Aqui é só a estimativa pela ficha dos produtos.</p>
        {missing.length > 0 && <p className="muted small">Sem ficha de filamento: {missing.map(i => i.name).join(', ')}.</p>}
        {est.size > 0 && <div className="table-wrap"><table className="table">
          <thead><tr><th>Filamento</th><th className="r">Estimado</th><th className="r">Em estoque</th></tr></thead>
          <tbody>{[...est].map(([fid, g]) => {
            const f = filaments.find(x => x.id === fid)
            return <tr key={fid}><td>{name(fid)}</td><td className="r">{fmtGrams(g)}</td>
              <td className={`r ${f && Number(f.stock_g) < g ? 'txt-red' : ''}`}>{f ? fmtGrams(f.stock_g) : ''}</td></tr>
          })}</tbody>
        </table></div>}
      </>
    )
  }

  async function run<T>(fn: () => PromiseLike<{ error: unknown } & T>, ok?: string) {
    setBusy(true)
    const res = await fn()
    setBusy(false)
    if (res.error) { toast(friendlyError(res.error), 'error'); return false }
    if (ok) toast(ok)
    load(); return true
  }
  const updateMove = (m: FilamentMove, patch: Partial<FilamentMove>) =>
    run(() => supabase.from('filament_moves').update(patch).eq('id', m.id), 'Filamento do pedido atualizado.')

  function changeGrams(m: FilamentMove, text: string) {
    const g = parseNumber(text)
    if (!(g > 0)) { toast('Informe os gramas usados.', 'error'); return }
    if (-g !== Number(m.grams)) updateMove(m, { grams: -Math.round(g * 100) / 100 })
  }
  async function recalc() {
    if (consumed.length && !confirm('Refazer o filamento deste pedido pela ficha atual dos produtos? As linhas abaixo serão substituídas.')) return
    setBusy(true)
    const { data, error } = await supabase.rpc('consume_order_filaments', { p_order: orderId })
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    toast(data ? 'Filamento baixado pela ficha dos produtos.' : 'Nenhum item deste pedido tem ficha de filamento.'); load()
  }
  async function addLine() {
    const g = parseNumber(add.grams)
    if (!add.filament_id || !(g > 0)) return toast('Escolha o filamento e informe os gramas.', 'error')
    const done = await run(() => supabase.from('filament_moves').insert({ filament_id: add.filament_id, kind: 'consumo', grams: -Math.round(g * 100) / 100, order_id: orderId, notes: 'Lançado no pedido' }), 'Consumo lançado.')
    if (done) setAdd({ filament_id: '', grams: '' })
  }

  return (
    <>
      <div className="section-head">
        <h2 className="section-title">Filamento usado</h2>
        {status !== 'aguardando' && <button className="btn btn-outline" disabled={busy} onClick={recalc}>{consumed.length ? 'Recalcular pela ficha' : 'Baixar pela ficha'}</button>}
      </div>
      {status === 'aguardando' && consumed.length === 0 && <p className="muted">O filamento é baixado do estoque automaticamente quando o pedido entra em produção.</p>}
      {status !== 'aguardando' && consumed.length === 0 && <p className="muted">Nenhum filamento lançado neste pedido.</p>}
      {missing.length > 0 && <p className="muted small">Sem ficha de filamento: {missing.map(i => i.name).join(', ')}. Lance o consumo abaixo ou cadastre a ficha em Produtos.</p>}
      {consumed.length > 0 && <div className="table-wrap"><table className="table">
        <thead><tr><th>Filamento</th><th className="r">Gramas</th><th></th></tr></thead>
        <tbody>{consumed.map(m => (
          <tr key={m.id}>
            <td><select className="inline-select" disabled={busy} value={m.filament_id} onChange={e => updateMove(m, { filament_id: e.target.value })}>
              {filaments.filter(f => f.active || f.id === m.filament_id).map(f => <option key={f.id} value={f.id}>{filamentName(f)}</option>)}
            </select>{m.auto && <span className="muted small"> · pela ficha</span>}</td>
            <td className="r"><input key={m.grams} className="inline-select" style={{ width: 90, textAlign: 'right' }} inputMode="decimal" disabled={busy}
              defaultValue={String(-Number(m.grams)).replace('.', ',')} onBlur={e => changeGrams(m, e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} /></td>
            <td className="r"><button className="link danger" disabled={busy} onClick={() => {
              if (confirm(`Devolver ${fmtGrams(-Number(m.grams))} de ${name(m.filament_id)} ao estoque?`)) run(() => supabase.from('filament_moves').delete().eq('id', m.id), 'Filamento devolvido ao estoque.')
            }}>Excluir</button></td>
          </tr>))}
          <tr className="total-row"><td className="r">Total</td><td className="r">{fmtGrams(-consumed.reduce((s, m) => s + Number(m.grams), 0))}</td><td></td></tr>
        </tbody>
      </table></div>}
      <div className="inline-form" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', marginBottom: 16 }}>
        <label>Lançar filamento<select value={add.filament_id} onChange={e => setAdd({ ...add, filament_id: e.target.value })}>
          <option value="">Escolha...</option>
          {filaments.filter(f => f.active).map(f => <option key={f.id} value={f.id}>{filamentName(f)} ({fmtGrams(f.stock_g)})</option>)}</select></label>
        <label>Gramas<input inputMode="decimal" style={{ width: 100 }} value={add.grams} onChange={e => setAdd({ ...add, grams: e.target.value })} /></label>
        <button className="btn btn-outline" disabled={busy} onClick={addLine}>Lançar</button>
      </div>
    </>
  )
}
