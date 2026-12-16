import { useEffect, useState, type FormEvent } from 'react'
import { supabase, friendlyError } from '../lib/supabase'
import type { PricingCalc, Product, SupplierPrice } from '../lib/types'
import { money, parseNumber } from '../lib/format'
import { fmtDate } from '../lib/labels'
import { loadSettings } from '../lib/data'
import { useToast } from '../components/Toast'

const FIELDS = [
  ['filament_g', 'Filamento usado (g)'], ['filament_price_kg', 'Preço do filamento (R$/kg)'], ['print_hours', 'Tempo de impressão (h)'],
  ['printer_power_w', 'Consumo da impressora (W)'], ['energy_price_kwh', 'Energia (R$/kWh)'], ['printer_price', 'Valor da impressora (R$)'],
  ['printer_life_hours', 'Vida útil (horas)'], ['extra_costs', 'Custos adicionais (R$)'], ['margin_pct', 'Margem de lucro (%)'],
] as const
type Key = typeof FIELDS[number][0]
const r2 = (n: number) => Math.round(n * 100) / 100

/** Mesmas fórmulas usadas no banco (pricing_calcs / pricing_calcs_v). */
export function computePricing(v: Record<Key, number>) {
  const material = r2(v.filament_g / 1000 * v.filament_price_kg)
  const energy = r2(v.printer_power_w / 1000 * v.print_hours * v.energy_price_kwh)
  const depreciation = v.printer_life_hours > 0 ? r2(v.printer_price / v.printer_life_hours * v.print_hours) : 0
  const total = r2(material + energy + depreciation + v.extra_costs)
  const price = r2(total * (1 + v.margin_pct / 100))
  const profit = r2(total * v.margin_pct / 100)
  return { material, energy, depreciation, total, price, profit, marginOnPrice: price > 0 ? (profit / price) * 100 : 0 }
}

export default function Pricing() {
  const toast = useToast()
  const [form, setForm] = useState<Record<Key, string>>(Object.fromEntries(FIELDS.map(([k]) => [k, ''])) as Record<Key, string>)
  const [title, setTitle] = useState('')
  const [productId, setProductId] = useState('')
  const [products, setProducts] = useState<Product[]>([])
  const [filaments, setFilaments] = useState<(SupplierPrice & { suppliers: { name: string } })[]>([])
  const [saved, setSaved] = useState<PricingCalc[]>([])
  const [busy, setBusy] = useState(false)

  async function loadSaved() {
    const { data, error } = await supabase.from('pricing_calcs_v').select('*').order('created_at', { ascending: false })
    if (error) return toast(friendlyError(error), 'error')
    setSaved(data as PricingCalc[])
  }
  useEffect(() => {
    loadSettings().then(({ biz }) => setForm(f => ({ ...f,
      filament_price_kg: String(biz.filament_price_kg || '').replace('.', ','), energy_price_kwh: String(biz.energy_price_kwh || '').replace('.', ','),
      printer_power_w: String(biz.printer_power_w || '').replace('.', ','), printer_price: String(biz.printer_price || '').replace('.', ','),
      printer_life_hours: String(biz.printer_life_hours || '').replace('.', ','), margin_pct: String(biz.default_margin_pct || '').replace('.', ','),
    }))).catch(e => toast(friendlyError(e), 'error'))
    supabase.from('products').select('*').order('name').then(({ data }) => setProducts((data ?? []) as Product[]))
    supabase.from('supplier_prices').select('*, suppliers(name)').eq('unit', 'kg').order('quoted_on', { ascending: false })
      .then(({ data }) => setFilaments((data ?? []) as never))
    loadSaved()
  }, [])

  const nums = Object.fromEntries(FIELDS.map(([k]) => [k, parseNumber(form[k]) || 0])) as Record<Key, number>
  const invalid = FIELDS.find(([k]) => Number.isNaN(parseNumber(form[k])) || parseNumber(form[k]) < 0)
  const c = computePricing(nums)
  const product = products.find(p => p.id === productId)

  async function save(e: FormEvent) {
    e.preventDefault()
    if (invalid) return toast(`Valor inválido em "${invalid[1]}".`, 'error')
    if (!title.trim()) return toast('Dê um nome ao cálculo (ex.: nome da peça).', 'error')
    setBusy(true)
    const { error } = await supabase.from('pricing_calcs').insert({ title: title.trim(), product_id: productId || null, ...nums })
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    toast('Cálculo salvo.'); loadSaved()
  }
  async function applyPrice(p: Product, price: number) {
    if (!confirm(`Alterar o valor de venda de "${p.name}" de ${money(p.price)} para ${money(price)}?`)) return
    const { error } = await supabase.from('products').update({ price }).eq('id', p.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Valor de venda atualizado.')
    setProducts(ps => ps.map(x => x.id === p.id ? { ...x, price } : x))
  }
  async function remove(pc: PricingCalc) {
    if (!confirm(`Excluir o cálculo "${pc.title}"?`)) return
    const { error } = await supabase.from('pricing_calcs').delete().eq('id', pc.id)
    if (error) return toast(friendlyError(error), 'error')
    loadSaved()
  }
  function loadCalc(pc: PricingCalc) {
    setTitle(pc.title); setProductId(pc.product_id ?? '')
    setForm(Object.fromEntries(FIELDS.map(([k]) => [k, String(pc[k]).replace('.', ',')])) as Record<Key, string>)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  return (
    <section>
      <div className="page-head"><h1>Precificação</h1></div>
      <div className="pricing-layout">
        <form className="panel" onSubmit={save}>
          <label>Nome do cálculo *<input value={title} onChange={e => setTitle(e.target.value)} placeholder="Ex.: Vaso geométrico 15 cm" /></label>
          <label>Produto vinculado (opcional)<select value={productId} onChange={e => setProductId(e.target.value)}>
            <option value="">Nenhum</option>{products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          {filaments.length > 0 && <label>Usar preço de filamento de fornecedor
            <select value="" onChange={e => { const f = filaments.find(x => x.id === e.target.value); if (f) setForm({ ...form, filament_price_kg: String(f.price).replace('.', ',') }) }}>
              <option value="">Selecione...</option>
              {filaments.map(f => <option key={f.id} value={f.id}>{f.item} · {f.suppliers.name} · {money(f.price)}/kg ({fmtDate(f.quoted_on)})</option>)}
            </select></label>}
          <div className="form-grid">
            {FIELDS.map(([k, label]) => <label key={k}>{label}<input inputMode="decimal" value={form[k]} onChange={e => setForm({ ...form, [k]: e.target.value })} placeholder="0" /></label>)}
          </div>
          <p className="muted small">Os valores padrão vêm de Configurações. Bambu Lab P2S: confira o consumo médio real (W) da sua impressora.</p>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar cálculo'}</button>
        </form>
        <div className="panel result">
          <h3>Resultado</h3>
          <div className="kv"><span>Material</span>{money(c.material)}</div>
          <div className="kv"><span>Energia</span>{money(c.energy)}</div>
          <div className="kv"><span>Depreciação</span>{money(c.depreciation)}</div>
          <div className="kv"><span>Adicionais</span>{money(nums.extra_costs)}</div>
          <div className="kv big"><span>Custo total</span><strong>{money(c.total)}</strong></div>
          <div className="kv"><span>Lucro</span><strong className="txt-green">{money(c.profit)}</strong></div>
          <div className="kv"><span>Margem</span>{nums.margin_pct.toLocaleString('pt-BR')}% sobre o custo · {c.marginOnPrice.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% do preço</div>
          <div className="kv big"><span>Preço sugerido</span><strong className="price">{money(c.price)}</strong></div>
          {product && <div className="apply">
            <p className="muted small">Valor de venda atual de “{product.name}”: <strong>{money(product.price)}</strong>. O valor de venda é independente; só muda se você aplicar.</p>
            <button className="btn btn-outline" disabled={c.price <= 0} onClick={() => applyPrice(product, c.price)}>Aplicar preço sugerido ao produto</button>
          </div>}
        </div>
      </div>

      <h2 className="section-title">Cálculos salvos</h2>
      {saved.length === 0 && <p className="muted">Nenhum cálculo salvo.</p>}
      {saved.length > 0 && <div className="table-wrap"><table className="table">
        <thead><tr><th>Nome</th><th className="r">Custo</th><th className="r">Margem</th><th className="r">Sugerido</th><th>Produto (venda atual)</th><th></th></tr></thead>
        <tbody>{saved.map(pc => { const p = products.find(x => x.id === pc.product_id); return (
          <tr key={pc.id}><td>{pc.title}</td><td className="r">{money(pc.total_cost)}</td><td className="r">{Number(pc.margin_pct).toLocaleString('pt-BR')}%</td>
            <td className="r">{money(pc.suggested_price)}</td><td>{p ? `${p.name} (${money(p.price)})` : '-'}</td>
            <td className="r nowrap"><button className="link" onClick={() => loadCalc(pc)}>Abrir</button><button className="link danger" onClick={() => remove(pc)}>Excluir</button></td></tr>) })}</tbody>
      </table></div>}
    </section>
  )
}
