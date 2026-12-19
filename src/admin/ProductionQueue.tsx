import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { FilamentV, OrderPart, ProductFilament } from '../lib/types'
import { fmtDate } from '../lib/labels'
import { filamentName, fmtGrams } from '../lib/filaments'
import { fmtQty, loadPrinterNames } from '../lib/parts'
import { useToast } from '../components/Toast'

type QueuePart = OrderPart & { orders: { number: number; status: string; due_date: string | null; customers: { name: string } | null } }
interface Group { key: string; filament: FilamentV | null; parts: QueuePart[]; units: number; orders: number; due: string | null }

/** Cor da parte: a escolhida na parte do produto ou, para peça inteira, a única cor da ficha do produto. */
function partFilament(p: OrderPart, recipes: ProductFilament[]): string | null {
  if (p.filament_id) return p.filament_id
  if (!p.product_id || p.part_id) return null
  const r = recipes.filter(x => x.product_id === p.product_id)
  return r.length === 1 ? r[0].filament_id : null
}

const dueKey = (d: string | null) => d ?? '9999-12-31'

/**
 * Fila de produção: junta as partes que faltam imprimir, de todos os pedidos em aberto, pela cor do filamento,
 * para trocar menos de carretel. O grupo sugerido é o que tem o prazo mais próximo.
 */
export function ProductionQueue({ reloadKey, busyPrinters, onChanged }: { reloadKey: string; busyPrinters: string[]; onChanged: () => void }) {
  const toast = useToast()
  const [groups, setGroups] = useState<Group[] | null>(null)
  const [printers, setPrinters] = useState<string[]>([])
  const [starting, setStarting] = useState<Group | null>(null)

  useEffect(() => { loadPrinterNames().then(setPrinters) }, [])
  useEffect(() => {
    (async () => {
      const [p, r, f] = await Promise.all([
        supabase.from('order_parts').select('*, orders!inner(number, status, due_date, customers(name))')
          .eq('status', 'pendente').in('orders.status', ['aguardando', 'em_producao']),
        supabase.from('product_filaments').select('*'),
        supabase.from('filaments_v').select('*'),
      ])
      if (p.error) { toast(friendlyError(p.error), 'error'); setGroups([]); return }
      const recipes = (r.data ?? []) as ProductFilament[]
      const fils = (f.data ?? []) as FilamentV[]
      const map = new Map<string, Group>()
      for (const part of p.data as unknown as QueuePart[]) {
        const fid = partFilament(part, recipes)
        const key = fid ?? 'sem-cor'
        let g = map.get(key)
        if (!g) { g = { key, filament: fils.find(x => x.id === fid) ?? null, parts: [], units: 0, orders: 0, due: null }; map.set(key, g) }
        g.parts.push(part)
      }
      for (const g of map.values()) {
        g.parts.sort((a, b) => dueKey(a.orders.due_date).localeCompare(dueKey(b.orders.due_date)) || a.orders.number - b.orders.number || a.position - b.position)
        g.units = g.parts.reduce((s, x) => s + Number(x.quantity) - Number(x.done_qty), 0)
        g.orders = new Set(g.parts.map(x => x.order_id)).size
        g.due = g.parts.find(x => x.orders.due_date)?.orders.due_date ?? null
      }
      const list = [...map.values()].sort((a, b) =>
        Number(a.key === 'sem-cor') - Number(b.key === 'sem-cor') ||
        dueKey(a.due).localeCompare(dueKey(b.due)) || b.orders - a.orders || b.parts.length - a.parts.length)
      setGroups(list)
    })()
  }, [reloadKey])

  if (!groups) return null
  const busy = new Set(busyPrinters.map(n => n.toLowerCase()))
  const free = printers.filter(n => !busy.has(n.toLowerCase()))
  const withColor = groups.filter(g => g.key !== 'sem-cor')
  const next = withColor[0]

  return (
    <>
      <h2 className="section-title">Fila por cor</h2>
      {groups.length === 0 ? <p className="muted">Nenhuma parte esperando impressão.</p> : <>
        <p className="muted small">Partes que faltam imprimir, de todos os pedidos em aberto, juntas pela cor do filamento: imprima um grupo de uma vez e troque menos de carretel.
          {printers.length > 0 && <> Impressoras livres: <strong>{free.length ? free.join(', ') : 'nenhuma'}</strong>.</>}</p>
        {next && <div className="panel highlight">
          <strong>Próximo a imprimir: {filamentName(next.filament ?? { brand: '?', material: '?', color: '?' })}</strong>
          <div className="small">{next.parts.length} {next.parts.length === 1 ? 'parte' : 'partes'} ({fmtQty(next.units)} un.) de {next.orders} {next.orders === 1 ? 'pedido' : 'pedidos'}{next.due ? ` · prazo mais próximo ${fmtDate(next.due)}` : ''}</div>
        </div>}
        <div className="queue-groups">
          {groups.map(g => (
            <div key={g.key} className={`panel queue-group ${g === next ? 'next' : ''}`}>
              <div className="production-head">
                <strong>{g.filament ? filamentName(g.filament) : 'Cor não definida'}</strong>
                <span className="muted small">{g.parts.length} {g.parts.length === 1 ? 'parte' : 'partes'} · {fmtQty(g.units)} un. · {g.orders} {g.orders === 1 ? 'pedido' : 'pedidos'}{g.due ? ` · prazo ${fmtDate(g.due)}` : ''}</span>
                {g.filament && (g.filament.low
                  ? <span className="tag tag-red" style={{ cursor: 'default' }}>Estoque baixo: {fmtGrams(g.filament.stock_g)}</span>
                  : <span className="muted small">estoque {fmtGrams(g.filament.stock_g)}</span>)}
                <button className="btn btn-primary btn-sm" style={{ marginLeft: 'auto' }} onClick={() => setStarting(g)}>Imprimir este grupo</button>
              </div>
              {g.key === 'sem-cor' && <p className="muted small">Escolha o filamento de cada parte no cadastro do produto (Partes de impressão) para estas partes entrarem no grupo da cor certa.</p>}
              <ul className="queue-parts">
                {g.parts.map(p => (
                  <li key={p.id}><Link to={`/gestor/pedidos/${p.order_id}`}>nº {p.orders.number}</Link> · {p.orders.customers?.name} · <strong>{p.item_name}: {p.name}</strong>
                    {Number(p.quantity) > 1 && ` · faltam ${fmtQty(Number(p.quantity) - Number(p.done_qty))}`}
                    {p.orders.due_date && <span className="muted"> · prazo {fmtDate(p.orders.due_date)}</span>}</li>))}
              </ul>
            </div>))}
        </div>
      </>}
      {starting && <StartGroup group={starting} printers={printers} free={free} onClose={() => setStarting(null)}
        onDone={msg => { setStarting(null); toast(msg); onChanged() }} />}
    </>
  )
}

function StartGroup({ group, printers, free, onClose, onDone }: {
  group: Group; printers: string[]; free: string[]; onClose: () => void; onDone: (msg: string) => void
}) {
  const [printer, setPrinter] = useState(free[0] ?? printers[0] ?? '')
  const [ids, setIds] = useState<Set<string>>(new Set(group.parts.map(p => p.id)))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function start() {
    if (!printer) return setError('Escolha a impressora.')
    if (ids.size === 0) return setError('Marque pelo menos uma parte.')
    setBusy(true)
    const { error } = await supabase.from('order_parts').update({ status: 'imprimindo', printer_name: printer }).in('id', [...ids])
    setBusy(false)
    if (error) return setError(friendlyError(error))
    onDone(`${ids.size} ${ids.size === 1 ? 'parte imprimindo' : 'partes imprimindo'} na ${printer}.`)
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="modal narrow">
        <h2>Imprimir: {group.filament ? filamentName(group.filament) : 'cor não definida'}</h2>
        <label>Impressora
          <select value={printer} onChange={e => setPrinter(e.target.value)}>
            {printers.map(n => <option key={n} value={n}>{n}{free.includes(n) ? '' : ' (ocupada)'}</option>)}
          </select></label>
        <p className="small">Marque o que vai nesta mesa:</p>
        <div className="queue-checks">
          {group.parts.map(p => (
            <label key={p.id} className="check">
              <input type="checkbox" checked={ids.has(p.id)} onChange={e => { const n = new Set(ids); if (e.target.checked) n.add(p.id); else n.delete(p.id); setIds(n) }} />
              nº {p.orders.number} · {p.item_name}: {p.name}{Number(p.quantity) > 1 ? ` (${fmtQty(Number(p.quantity) - Number(p.done_qty))} un.)` : ''}
            </label>))}
        </div>
        <p className="muted small">As partes ficam "Imprimindo" nesta impressora. Quando terminar, marque “✓ Pronta” ou ligue a impressão em Impressoras.</p>
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy} onClick={start}>{busy ? 'Salvando...' : 'Começar'}</button>
        </div>
      </div>
    </div>
  )
}
