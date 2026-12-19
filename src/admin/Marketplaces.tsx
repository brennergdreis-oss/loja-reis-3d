import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Product } from '../lib/types'
import { money, parseNumber } from '../lib/format'
import { fmtDate, fmtDateTime, STATUS, today } from '../lib/labels'
import { useToast } from '../components/Toast'
import {
  feeFor, LISTING_STATUS, MKT_STATUS, mktCall, profitFor, PROVIDER_HELP, returnUrl, suggestPrice,
  type FeeRule, type Listing, type ListingV, type Marketplace,
} from '../lib/marketplaces'

type Tab = 'anuncios' | 'taxas' | 'pedidos' | 'conta'
const TABS: [Tab, string][] = [['anuncios', 'Anúncios e preços'], ['taxas', 'Taxas'], ['pedidos', 'Pedidos'], ['conta', 'Conta e conexão']]
const num = (s: string) => parseNumber(s)
const str = (n: number | null | undefined) => n == null ? '' : String(n).replace('.', ',')
const pctFmt = (n: number) => `${Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 })}%`

export default function Marketplaces() {
  const toast = useToast()
  const [mkts, setMkts] = useState<Marketplace[] | null>(null)
  const [sel, setSel] = useState('')
  const [tab, setTab] = useState<Tab>('anuncios')
  const [taxPct, setTaxPct] = useState<number | null>(null)
  const [creating, setCreating] = useState(false)

  async function load() {
    const [m, b] = await Promise.all([
      supabase.from('marketplaces_v').select('*').order('position').order('name'),
      supabase.from('business_settings').select('sales_tax_pct, tax_regime').eq('id', 1).single(),
    ])
    if (m.error) { toast(friendlyError(m.error), 'error'); setMkts([]); return }
    const list = m.data as Marketplace[]
    setMkts(list)
    setSel(s => s && list.some(x => x.id === s) ? s : list[0]?.id ?? '')
    if (!b.error) { setTaxPct(b.data.sales_tax_pct == null ? null : Number(b.data.sales_tax_pct)); setRegime(b.data.tax_regime ?? '') }
  }
  const [regime, setRegime] = useState('')
  useEffect(() => { load() }, [])
  const m = mkts?.find(x => x.id === sel)

  return (
    <section>
      <div className="page-head"><h1>Marketplaces</h1>
        <button className="btn btn-outline" onClick={() => setCreating(true)}>+ Plataforma</button></div>

      <TaxPanel taxPct={taxPct} regime={regime} onSaved={load} />

      {mkts === null && <p className="muted">Carregando...</p>}
      {mkts && mkts.length === 0 && <p className="muted">Nenhuma plataforma cadastrada.</p>}
      {mkts && mkts.length > 0 && <div className="chips">
        {mkts.map(x => <button key={x.id} className={`chip ${x.id === sel ? 'active' : ''}`} onClick={() => setSel(x.id)}>{x.name}</button>)}
      </div>}

      {m && <>
        <div className="panel mkt-head">
          <div>
            <h2>{m.name} <span className={`status ${MKT_STATUS[m.status].cls}`}>{MKT_STATUS[m.status].label}</span></h2>
            <p className="muted small">
              Conta: {m.account_type ? m.account_type.toUpperCase() : 'não definida'}
              {m.provider !== 'manual' && <> · {m.connected ? <>conectada{m.seller_name ? ` (${m.seller_name})` : ''}{m.last_sync_at ? ` · pedidos lidos em ${fmtDateTime(m.last_sync_at)}` : ''}</> : 'não conectada'}</>}
              {m.fees_checked_on && <> · taxas conferidas em {fmtDate(m.fees_checked_on)}</>}
            </p>
            {m.notes && <p className="small">{m.notes}</p>}
            {m.last_error && <div className="alert error small">Último erro: {m.last_error}</div>}
          </div>
          {m.store_url && <a className="btn btn-outline" href={m.store_url} target="_blank" rel="noopener">Ver loja ↗</a>}
        </div>
        <div className="chips">
          {TABS.map(([k, l]) => <button key={k} className={`chip small ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{l}</button>)}
        </div>
        {tab === 'anuncios' && <ListingsTab key={m.id} m={m} taxPct={taxPct ?? 0} />}
        {tab === 'taxas' && <RulesTab key={m.id} m={m} />}
        {tab === 'pedidos' && <OrdersTab key={m.id} m={m} onChanged={load} />}
        {tab === 'conta' && <AccountTab key={m.id} m={m} onSaved={load} onDeleted={() => { setSel(''); load() }} />}
      </>}

      {creating && <NewMarketplace count={mkts?.length ?? 0} onClose={() => setCreating(false)} onSaved={id => { setCreating(false); setSel(id); setTab('conta'); load() }} />}
    </section>
  )
}

// ---------------------------------------------------------------------
function TaxPanel({ taxPct, regime, onSaved }: { taxPct: number | null; regime: string; onSaved: () => void }) {
  const toast = useToast()
  const [edit, setEdit] = useState(false)
  const [pct, setPct] = useState('')
  const [reg, setReg] = useState('')
  useEffect(() => { setPct(str(taxPct)); setReg(regime) }, [taxPct, regime, edit])
  async function save(e: FormEvent) {
    e.preventDefault()
    const v = pct.trim() ? num(pct) : null
    if (v != null && (Number.isNaN(v) || v < 0 || v >= 100)) return toast('Percentual inválido.', 'error')
    const { error } = await supabase.from('business_settings').update({ sales_tax_pct: v, tax_regime: reg.trim() || null }).eq('id', 1)
    if (error) return toast(friendlyError(error), 'error')
    toast('Imposto salvo.'); setEdit(false); onSaved()
  }
  if (!edit) return (
    <div className={`panel ${taxPct == null ? 'warn' : ''} tax-line`}>
      <span><strong>Imposto sobre as vendas:</strong> {taxPct == null ? 'não informado (os cálculos usam 0%)' : pctFmt(taxPct)}{regime ? ` · ${regime}` : ''}</span>
      <button className="link" onClick={() => setEdit(true)}>Alterar</button>
    </div>)
  return (
    <form className="panel" onSubmit={save}>
      <div className="form-grid">
        <label>Imposto sobre a venda (%)<input inputMode="decimal" value={pct} onChange={e => setPct(e.target.value)} placeholder="Ex.: 4,5" /></label>
        <label>Regime / observação<input value={reg} onChange={e => setReg(e.target.value)} placeholder="Ex.: Simples Nacional, Anexo II" /></label>
      </div>
      <p className="muted small">Confirme a alíquota com o contador. Referência do Simples Nacional (1ª faixa, até R$ 180 mil em 12 meses):
        {' '}<button type="button" className="link" onClick={() => { setPct('4'); setReg('Simples Nacional, Anexo I (comércio), 1ª faixa') }}>Anexo I, comércio: 4%</button> ·
        {' '}<button type="button" className="link" onClick={() => { setPct('4,5'); setReg('Simples Nacional, Anexo II (indústria), 1ª faixa') }}>Anexo II, indústria: 4,5%</button>.
        {' '}Vendendo no CPF, deixe em branco.</p>
      <div className="row-actions"><button type="button" className="btn btn-outline" onClick={() => setEdit(false)}>Cancelar</button>
        <button className="btn btn-primary">Salvar</button></div>
    </form>)
}

// ---------------------------------------------------------------------
function ListingsTab({ m, taxPct }: { m: Marketplace; taxPct: number }) {
  const toast = useToast()
  const [rules, setRules] = useState<FeeRule[]>([])
  const [list, setList] = useState<ListingV[] | null>(null)
  const [products, setProducts] = useState<Product[]>([])
  const [costs, setCosts] = useState<Record<string, number>>({})
  const blank = { id: '', product_id: '', listing_type: '', category: '', price: '', shipping_cost: '', extra_cost: '', status: 'rascunho' as Listing['status'], external_id: '', sku: '', url: '', notes: '' }
  const [f, setF] = useState(blank)

  async function load() {
    const [r, l, p, c] = await Promise.all([
      supabase.from('marketplace_fee_rules').select('*').eq('marketplace_id', m.id).order('position'),
      supabase.from('marketplace_listings_v').select('*').eq('marketplace_id', m.id).order('product_name'),
      supabase.from('products').select('*').order('name'),
      supabase.from('pricing_calcs_v').select('product_id, total_cost, created_at').not('product_id', 'is', null).order('created_at', { ascending: false }),
    ])
    const err = r.error ?? l.error ?? p.error ?? c.error
    if (err) { toast(friendlyError(err), 'error'); setList([]); return }
    setRules(r.data as FeeRule[]); setList(l.data as ListingV[]); setProducts(p.data as Product[])
    const map: Record<string, number> = {}
    for (const x of c.data as { product_id: string; total_cost: number }[]) if (!(x.product_id in map)) map[x.product_id] = Number(x.total_cost)
    setCosts(map)
  }
  useEffect(() => { load() }, [m.id])

  const types = useMemo(() => [...new Set(rules.map(r => r.listing_type).filter(Boolean))] as string[], [rules])
  const cats = useMemo(() => [...new Set(rules.map(r => r.category).filter(Boolean))] as string[], [rules])
  const product = products.find(p => p.id === f.product_id)
  const cost = product ? costs[product.id] : undefined
  const price = num(f.price)
  const shipping = f.shipping_cost.trim() ? num(f.shipping_cost) : Number(m.default_shipping_cost)
  const extra = num(f.extra_cost)
  const lt = f.listing_type || null, cat = f.category || null
  const base = { shipping: shipping || 0, extra: extra || 0, cost: cost ?? 0, taxPct }
  const sim = price > 0 ? profitFor(rules, lt, cat, { ...base, price }) : null
  const storeProfit = product ? Math.round((Number(product.price) - Number(product.price) * taxPct / 100 - (cost ?? 0)) * 100) / 100 : null
  const suggested = product && storeProfit != null ? suggestPrice(rules, lt, cat, base, storeProfit) : null

  function pick(id: string) {
    const p = products.find(x => x.id === id)
    setF({ ...f, product_id: id, price: f.price || (p ? str(p.price) : '') })
  }
  function editRow(l: ListingV) {
    setF({ id: l.id, product_id: l.product_id, listing_type: l.listing_type ?? '', category: l.category ?? '', price: str(l.price),
      shipping_cost: str(l.shipping_cost), extra_cost: Number(l.extra_cost) ? str(l.extra_cost) : '', status: l.status,
      external_id: l.external_id ?? '', sku: l.sku ?? '', url: l.url ?? '', notes: l.notes ?? '' })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  async function save(e: FormEvent) {
    e.preventDefault()
    if (!f.product_id) return toast('Escolha o produto.', 'error')
    if (!(price > 0)) return toast('Informe o preço na plataforma.', 'error')
    if ([shipping, extra].some(Number.isNaN)) return toast('Valor inválido em envio ou embalagem.', 'error')
    if (f.url.trim() && !/^https:\/\//i.test(f.url.trim())) return toast('O link do anúncio deve começar com https://', 'error')
    const row = { marketplace_id: m.id, product_id: f.product_id, listing_type: lt, category: cat, price,
      shipping_cost: f.shipping_cost.trim() ? shipping : null, extra_cost: extra || 0, status: f.status,
      external_id: f.external_id.trim() || null, sku: f.sku.trim() || null, url: f.url.trim() || null, notes: f.notes.trim() || null }
    const { error } = f.id ? await supabase.from('marketplace_listings').update(row).eq('id', f.id) : await supabase.from('marketplace_listings').insert(row)
    if (error) return toast(error.message.includes('marketplace_listings_uq') ? 'Este produto já tem anúncio deste tipo aqui. Edite o existente.'
      : error.message.includes('marketplace_listings_ext_uq') ? 'Já existe um anúncio com este ID.' : friendlyError(error), 'error')
    toast('Anúncio salvo.'); setF(blank); load()
  }
  async function remove(l: ListingV) {
    if (!confirm(`Excluir o anúncio de "${l.product_name}" no ${m.name}? (Só sai do Gestor; não mexe na plataforma.)`)) return
    const { error } = await supabase.from('marketplace_listings').delete().eq('id', l.id)
    if (error) return toast(friendlyError(error), 'error')
    load()
  }

  return <>
    <div className="pricing-layout">
      <form className="panel" onSubmit={save}>
        <h3>{f.id ? 'Editar anúncio' : 'Simular e cadastrar anúncio'}</h3>
        <label>Produto *<select value={f.product_id} onChange={e => pick(e.target.value)}>
          <option value="">Selecione...</option>{products.map(p => <option key={p.id} value={p.id}>{p.name} ({money(p.price)})</option>)}</select></label>
        <div className="form-grid">
          {types.length > 0 && <label>Tipo de anúncio<select value={f.listing_type} onChange={e => setF({ ...f, listing_type: e.target.value })}>
            <option value="">Selecione...</option>{types.map(t => <option key={t}>{t}</option>)}</select></label>}
          {cats.length > 0 && <label>Categoria (tipo de produto)<select value={f.category} onChange={e => setF({ ...f, category: e.target.value })}>
            <option value="">Outra / sem regra própria</option>{cats.map(t => <option key={t}>{t}</option>)}</select></label>}
          <label>Preço na plataforma (R$) *<input inputMode="decimal" value={f.price} onChange={e => setF({ ...f, price: e.target.value })} /></label>
          <label>Custo de envio (R$)<input inputMode="decimal" value={f.shipping_cost} onChange={e => setF({ ...f, shipping_cost: e.target.value })} placeholder={`Padrão: ${str(m.default_shipping_cost) || '0'}`} /></label>
          <label>Embalagem e outros (R$)<input inputMode="decimal" value={f.extra_cost} onChange={e => setF({ ...f, extra_cost: e.target.value })} placeholder="0" /></label>
          <label>Situação<select value={f.status} onChange={e => setF({ ...f, status: e.target.value as Listing['status'] })}>
            {Object.entries(LISTING_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>ID do anúncio na plataforma<input value={f.external_id} onChange={e => setF({ ...f, external_id: e.target.value })} placeholder={m.provider === 'mercadolivre' ? 'Ex.: MLB1234567890' : 'Número do anúncio'} /></label>
          <label>SKU<input value={f.sku} onChange={e => setF({ ...f, sku: e.target.value })} /></label>
        </div>
        <label>Link do anúncio<input value={f.url} onChange={e => setF({ ...f, url: e.target.value })} placeholder="https://..." /></label>
        <label>Observações<textarea rows={2} value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} /></label>
        <p className="muted small">O ID do anúncio (ou o SKU) liga os pedidos que chegam da plataforma ao produto, para entrarem certos na Produção.</p>
        <div className="row-actions">
          {f.id && <button type="button" className="btn btn-outline" onClick={() => setF(blank)}>Cancelar edição</button>}
          <button className="btn btn-primary">{f.id ? 'Salvar alterações' : 'Salvar anúncio'}</button>
        </div>
      </form>
      <div className="panel result">
        <h3>Quanto sobra por unidade</h3>
        {!sim && <p className="muted">Escolha o produto e o preço para ver as contas.</p>}
        {sim && <>
          <div className="kv"><span>Preço na plataforma</span>{money(price)}</div>
          <div className="kv"><span>Tarifa do {m.name}</span>− {money(sim.fee)}</div>
          <div className="kv"><span>Imposto ({pctFmt(taxPct)})</span>− {money(sim.tax)}</div>
          <div className="kv"><span>Envio</span>− {money(shipping || 0)}</div>
          <div className="kv"><span>Embalagem e outros</span>− {money(extra || 0)}</div>
          <div className="kv"><span>Custo de produção</span>{cost == null ? <span className="muted small">sem cálculo em Precificação</span> : <>− {money(cost)}</>}</div>
          <div className="kv big"><span>Lucro</span><strong className={sim.profit >= 0 ? 'txt-green' : 'txt-red'}>{money(sim.profit)}</strong></div>
          {product && storeProfit != null && <div className="kv"><span>Lucro vendendo na loja ({money(product.price)})</span>{money(storeProfit)}</div>}
          {suggested != null && <div className="apply">
            <p className="muted small">Para lucrar o mesmo que na loja, venda aqui por pelo menos:</p>
            <div className="kv big"><span>Preço sugerido</span><strong className="price">{money(suggested)}</strong></div>
            <button type="button" className="btn btn-outline" onClick={() => setF({ ...f, price: str(suggested) })}>Usar este preço</button>
          </div>}
        </>}
      </div>
    </div>

    <h2 className="section-title">Anúncios no {m.name}</h2>
    {list?.length === 0 && <p className="muted">Nenhum anúncio cadastrado.</p>}
    {list && list.length > 0 && <div className="table-wrap"><table className="table">
      <thead><tr><th>Produto</th><th>Tipo / categoria</th><th className="r">Preço</th><th className="r">Tarifa</th><th className="r">Imposto</th>
        <th className="r">Envio + emb.</th><th className="r">Custo</th><th className="r">Lucro</th><th className="r">Na loja</th><th>Situação</th><th></th></tr></thead>
      <tbody>{list.map(l => <tr key={l.id}>
        <td>{l.product_name}{l.external_id && <div className="muted small">{l.external_id}</div>}</td>
        <td className="small">{[l.listing_type, l.category].filter(Boolean).join(' · ') || '-'}</td>
        <td className="r">{money(l.price)}</td><td className="r">{money(l.fee)}</td><td className="r">{money(l.tax)}</td>
        <td className="r">{money(Number(l.shipping_used) + Number(l.extra_cost))}</td>
        <td className="r">{l.cost == null ? <span className="muted small">sem custo</span> : money(l.cost)}</td>
        <td className={`r ${Number(l.profit) < 0 ? 'txt-red' : 'txt-green'}`}><strong>{money(l.profit)}</strong></td>
        <td className="r">{money(l.store_profit)}</td>
        <td>{l.url ? <a href={l.url} target="_blank" rel="noopener">{LISTING_STATUS[l.status]} ↗</a> : LISTING_STATUS[l.status]}</td>
        <td className="r nowrap"><button className="link" onClick={() => editRow(l)}>Editar</button><button className="link danger" onClick={() => remove(l)}>Excluir</button></td>
      </tr>)}</tbody></table></div>}
  </>
}

// ---------------------------------------------------------------------
function RulesTab({ m }: { m: Marketplace }) {
  const toast = useToast()
  const [rules, setRules] = useState<FeeRule[] | null>(null)
  const [edit, setEdit] = useState<FeeRule | 'new' | null>(null)
  const [testPrice, setTestPrice] = useState('29,90')
  const [testType, setTestType] = useState('')
  const [testCat, setTestCat] = useState('')
  async function load() {
    const { data, error } = await supabase.from('marketplace_fee_rules').select('*').eq('marketplace_id', m.id).order('position')
    if (error) { toast(friendlyError(error), 'error'); setRules([]); return }
    setRules(data as FeeRule[])
  }
  useEffect(() => { load() }, [m.id])
  async function remove(r: FeeRule) {
    if (!confirm(`Excluir a regra "${r.label}"?`)) return
    const { error } = await supabase.from('marketplace_fee_rules').delete().eq('id', r.id)
    if (error) return toast(friendlyError(error), 'error')
    load()
  }
  const band = (r: FeeRule) => r.price_max == null ? (Number(r.price_min) > 0 ? `a partir de ${money(r.price_min)}` : 'qualquer preço')
    : `${money(r.price_min)} até ${money(Number(r.price_max) - 0.01)}`
  const types = [...new Set((rules ?? []).map(r => r.listing_type).filter(Boolean))] as string[]
  const cats = [...new Set((rules ?? []).map(r => r.category).filter(Boolean))] as string[]
  const tp = num(testPrice)

  return <>
    <div className="section-head"><p className="muted small">As regras que valem para o tipo de anúncio, a categoria e o preço são somadas.
      {m.fees_source && <> Fonte: {m.fees_source}.</>} Confira na central do vendedor quando abrir a conta e ajuste aqui se mudar.</p>
      <button className="btn btn-primary" onClick={() => setEdit('new')}>+ Regra</button></div>
    {rules && rules.length === 0 && <p className="muted">Nenhuma regra de taxa cadastrada.</p>}
    {rules && rules.length > 0 && <div className="table-wrap"><table className="table">
      <thead><tr><th>Regra</th><th>Tipo</th><th>Categoria</th><th>Faixa de preço</th><th className="r">%</th><th className="r">Fixo</th><th className="r">Teto</th><th></th></tr></thead>
      <tbody>{rules.map(r => <tr key={r.id}>
        <td>{r.label}{r.notes && <div className="muted small">{r.notes}</div>}</td><td>{r.listing_type ?? 'Todos'}</td><td>{r.category ?? 'Todas'}</td>
        <td className="small">{band(r)}</td><td className="r">{pctFmt(r.pct)}</td><td className="r">{money(r.fixed_fee)}</td><td className="r">{r.max_fee == null ? '-' : money(r.max_fee)}</td>
        <td className="r nowrap"><button className="link" onClick={() => setEdit(r)}>Editar</button><button className="link danger" onClick={() => remove(r)}>Excluir</button></td>
      </tr>)}</tbody></table></div>}
    {rules && rules.length > 0 && <div className="panel inline-form">
      <strong>Testar:</strong>
      <label>Preço<input inputMode="decimal" value={testPrice} onChange={e => setTestPrice(e.target.value)} /></label>
      {types.length > 0 && <label>Tipo<select value={testType} onChange={e => setTestType(e.target.value)}><option value="">-</option>{types.map(t => <option key={t}>{t}</option>)}</select></label>}
      {cats.length > 0 && <label>Categoria<select value={testCat} onChange={e => setTestCat(e.target.value)}><option value="">Outra</option>{cats.map(t => <option key={t}>{t}</option>)}</select></label>}
      <span>Tarifa: <strong>{tp > 0 ? money(feeFor(rules, testType || null, testCat || null, tp)) : '-'}</strong>{tp > 0 && <> ({(feeFor(rules, testType || null, testCat || null, tp) / tp * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% do preço)</>}</span>
    </div>}
    {edit && <RuleForm m={m} rule={edit === 'new' ? null : edit} next={(rules ?? []).length + 1} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load() }} />}
  </>
}

function RuleForm({ m, rule, next, onClose, onSaved }: { m: Marketplace; rule: FeeRule | null; next: number; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ label: rule?.label ?? '', listing_type: rule?.listing_type ?? '', category: rule?.category ?? '', price_min: str(rule?.price_min ?? 0),
    price_max: str(rule?.price_max), pct: str(rule?.pct ?? 0), fixed_fee: str(rule?.fixed_fee ?? 0), max_fee: str(rule?.max_fee), notes: rule?.notes ?? '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    const vals = { price_min: num(f.price_min), price_max: f.price_max.trim() ? num(f.price_max) : null, pct: num(f.pct), fixed_fee: num(f.fixed_fee), max_fee: f.max_fee.trim() ? num(f.max_fee) : null }
    if (!f.label.trim()) return setError('Dê um nome à regra.')
    if (Object.values(vals).some(v => v != null && (Number.isNaN(v) || v < 0))) return setError('Há um valor inválido.')
    if (vals.pct >= 100) return setError('Percentual deve ser menor que 100.')
    if (vals.price_max != null && vals.price_max <= vals.price_min) return setError('O "até menos de" deve ser maior que o "a partir de".')
    const row = { ...vals, label: f.label.trim(), listing_type: f.listing_type.trim() || null, category: f.category.trim() || null, notes: f.notes.trim() || null }
    setBusy(true)
    const { error } = rule ? await supabase.from('marketplace_fee_rules').update(row).eq('id', rule.id)
      : await supabase.from('marketplace_fee_rules').insert({ ...row, marketplace_id: m.id, position: next })
    setBusy(false)
    if (error) return setError(friendlyError(error))
    onSaved()
  }
  return <Modal onClose={onClose} busy={busy} onSubmit={submit}>
    <h3>{rule ? 'Editar regra' : 'Nova regra de taxa'}</h3>
    <label>Nome *<input value={f.label} onChange={e => setF({ ...f, label: e.target.value })} placeholder="Ex.: Comissão Clássico" /></label>
    <div className="form-grid">
      <label>Tipo de anúncio<input value={f.listing_type} onChange={e => setF({ ...f, listing_type: e.target.value })} placeholder="Vazio = todos" /></label>
      <label>Categoria<input value={f.category} onChange={e => setF({ ...f, category: e.target.value })} placeholder="Vazio = todas" /></label>
      <label>Preço a partir de (R$)<input inputMode="decimal" value={f.price_min} onChange={e => setF({ ...f, price_min: e.target.value })} /></label>
      <label>Até menos de (R$)<input inputMode="decimal" value={f.price_max} onChange={e => setF({ ...f, price_max: e.target.value })} placeholder="Vazio = sem limite" /></label>
      <label>Percentual (%)<input inputMode="decimal" value={f.pct} onChange={e => setF({ ...f, pct: e.target.value })} /></label>
      <label>Valor fixo por unidade (R$)<input inputMode="decimal" value={f.fixed_fee} onChange={e => setF({ ...f, fixed_fee: e.target.value })} /></label>
      <label>Teto desta regra (R$)<input inputMode="decimal" value={f.max_fee} onChange={e => setF({ ...f, max_fee: e.target.value })} placeholder="Vazio = sem teto" /></label>
    </div>
    <label>Observações<textarea rows={2} value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} /></label>
    {error && <div className="alert error">{error}</div>}
    <div className="modal-actions"><button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
      <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button></div>
  </Modal>
}

// ---------------------------------------------------------------------
interface MktOrder {
  id: string; number: number; created_at: string; status: keyof typeof STATUS; external_order_id: string; marketplace_status: string | null
  marketplace_fee: number | null; marketplace_received_at: string | null; customers: { name: string }; total?: number
}
function OrdersTab({ m, onChanged }: { m: Marketplace; onChanged: () => void }) {
  const toast = useToast()
  const [list, setList] = useState<MktOrder[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [receiving, setReceiving] = useState<MktOrder | null>(null)
  async function load() {
    const { data, error } = await supabase.from('orders').select('id, number, created_at, status, external_order_id, marketplace_status, marketplace_fee, marketplace_received_at, customers(name)')
      .eq('marketplace_id', m.id).order('created_at', { ascending: false }).limit(200)
    if (error) { toast(friendlyError(error), 'error'); setList([]); return }
    const rows = data as unknown as MktOrder[]
    if (rows.length) {
      const t = await supabase.from('orders_v').select('id, total').in('id', rows.map(r => r.id))
      const map = new Map((t.data ?? []).map(x => [x.id as string, Number(x.total)]))
      rows.forEach(r => { r.total = map.get(r.id) })
    }
    setList(rows)
  }
  useEffect(() => { load() }, [m.id])
  async function sync() {
    setBusy(true)
    try {
      const r = await mktCall<{ lidos: number; novos: number; atualizados: number; itens_sem_produto: number }>('sync', { id: m.id })
      toast(`${r.lidos} pedido(s) lidos: ${r.novos} novo(s), ${r.atualizados} atualizado(s).${r.itens_sem_produto ? ` ${r.itens_sem_produto} item(ns) sem anúncio ligado a produto.` : ''}`)
      load(); onChanged()
    } catch (e) { toast((e as Error).message, 'error'); onChanged() }
    setBusy(false)
  }
  return <>
    <div className="section-head">
      <p className="muted small">Pedidos pagos na plataforma entram em Pedidos como "Aguardando" e vão para a Produção. Quando a plataforma liberar o dinheiro, registre o repasse: entra a venda e sai a tarifa no fluxo de caixa.</p>
      {m.provider !== 'manual' && <button className="btn btn-primary" disabled={busy || !m.connected} onClick={sync} title={m.connected ? '' : 'Conecte a conta em "Conta e conexão"'}>
        {busy ? 'Buscando...' : 'Buscar pedidos agora'}</button>}
    </div>
    {m.provider !== 'manual' && !m.connected && <p className="muted small">Conta ainda não conectada: veja a aba "Conta e conexão".</p>}
    {list?.length === 0 && <p className="muted">Nenhum pedido do {m.name} ainda.</p>}
    {list && list.length > 0 && <div className="table-wrap"><table className="table">
      <thead><tr><th>Pedido</th><th>Data</th><th>Cliente</th><th className="r">Total</th><th className="r">Tarifa</th><th>Na plataforma</th><th>No Gestor</th><th>Repasse</th></tr></thead>
      <tbody>{list.map(o => <tr key={o.id}>
        <td><Link to={`/gestor/pedidos/${o.id}`}>#{o.number}</Link><div className="muted small">{o.external_order_id}</div></td>
        <td>{fmtDate(o.created_at)}</td><td>{o.customers?.name}</td><td className="r">{money(o.total)}</td>
        <td className="r">{o.marketplace_fee == null ? '-' : money(o.marketplace_fee)}</td>
        <td>{o.marketplace_status === 'cancelado' ? <span className="status st-red">Cancelado</span> : o.marketplace_status ?? '-'}</td>
        <td><span className={`status ${STATUS[o.status].cls}`}>{STATUS[o.status].label}</span></td>
        <td>{o.marketplace_received_at ? <span className="muted small">recebido {fmtDate(o.marketplace_received_at)}</span>
          : o.marketplace_status === 'cancelado' ? '-' : <button className="link" onClick={() => setReceiving(o)}>Registrar</button>}</td>
      </tr>)}</tbody></table></div>}
    {receiving && <ReceiveForm m={m} order={receiving} onClose={() => setReceiving(null)} onSaved={() => { setReceiving(null); load() }} />}
  </>
}

function ReceiveForm({ m, order, onClose, onSaved }: { m: Marketplace; order: MktOrder; onClose: () => void; onSaved: () => void }) {
  const [fee, setFee] = useState(str(order.marketplace_fee))
  const [date, setDate] = useState(today())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const fv = fee.trim() ? num(fee) : 0
  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    if (Number.isNaN(fv) || fv < 0) return setError('Tarifa inválida.')
    if (order.total != null && fv > order.total) return setError('A tarifa não pode ser maior que o total do pedido.')
    setBusy(true)
    const { error } = await supabase.rpc('marketplace_mark_received', { p_order: order.id, p_fee: fv, p_paid_on: date })
    setBusy(false)
    if (error) return setError(friendlyError(error))
    onSaved()
  }
  return <Modal onClose={onClose} busy={busy} onSubmit={submit} narrow>
    <h3>Repasse do pedido #{order.number}</h3>
    <p className="muted small">Total da venda: <strong>{money(order.total)}</strong>. Informe a tarifa que o {m.name} descontou (está no detalhe da venda na plataforma).</p>
    <div className="form-grid">
      <label>Tarifa descontada (R$)<input inputMode="decimal" value={fee} onChange={e => setFee(e.target.value)} /></label>
      <label>Data do repasse<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
    </div>
    {order.total != null && !Number.isNaN(fv) && <p>Você recebe: <strong>{money(order.total - fv)}</strong></p>}
    {error && <div className="alert error">{error}</div>}
    <div className="modal-actions"><button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
      <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Registrar repasse'}</button></div>
  </Modal>
}

// ---------------------------------------------------------------------
function AccountTab({ m, onSaved, onDeleted }: { m: Marketplace; onSaved: () => void; onDeleted: () => void }) {
  const toast = useToast()
  const [f, setF] = useState({ name: m.name, status: m.status, account_type: m.account_type ?? '', store_url: m.store_url ?? '',
    default_shipping_cost: str(m.default_shipping_cost), fees_checked_on: m.fees_checked_on ?? '', fees_source: m.fees_source ?? '', notes: m.notes ?? '',
    app_id: m.app_id ?? '', app_secret: '', redirect_uri: m.redirect_uri || returnUrl() })
  const [busy, setBusy] = useState(false)
  const help = m.provider !== 'manual' ? PROVIDER_HELP[m.provider] : null

  async function save(e?: FormEvent) {
    e?.preventDefault()
    const ship = num(f.default_shipping_cost)
    if (!f.name.trim()) { toast('Informe o nome.', 'error'); return false }
    if (Number.isNaN(ship) || ship < 0) { toast('Custo de envio inválido.', 'error'); return false }
    if (f.store_url.trim() && !/^https:\/\//i.test(f.store_url.trim())) { toast('O link da loja deve começar com https://', 'error'); return false }
    const row: Record<string, unknown> = { name: f.name.trim(), status: f.status, account_type: f.account_type || null, store_url: f.store_url.trim() || null,
      default_shipping_cost: ship, fees_checked_on: f.fees_checked_on || null, fees_source: f.fees_source.trim() || null, notes: f.notes.trim() || null }
    if (help) {
      row.app_id = f.app_id.trim() || null; row.redirect_uri = f.redirect_uri.trim() || null
      if (f.app_secret.trim()) row.app_secret = f.app_secret.trim()
    }
    setBusy(true)
    const { error } = await supabase.from('marketplaces').update(row).eq('id', m.id)
    setBusy(false)
    if (error) { toast(friendlyError(error), 'error'); return false }
    toast('Dados salvos.'); setF(x => ({ ...x, app_secret: '' })); onSaved()
    return true
  }
  async function connect() {
    if (!(await save())) return
    setBusy(true)
    try {
      const r = await mktCall<{ url: string }>('auth-url', { id: m.id })
      window.location.href = r.url
    } catch (e) { toast((e as Error).message, 'error'); setBusy(false) }
  }
  async function disconnect() {
    if (!confirm(`Desconectar a conta do ${m.name}? Os pedidos já importados continuam no Gestor.`)) return
    const { error } = await supabase.from('marketplaces').update({ access_token: null, refresh_token: null, token_expires_at: null, connected_at: null }).eq('id', m.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Conta desconectada.'); onSaved()
  }
  async function remove() {
    if (!confirm(`Excluir a plataforma ${m.name} com as taxas e anúncios cadastrados? (Não é possível se já houver pedidos dela.)`)) return
    const { error } = await supabase.from('marketplaces').delete().eq('id', m.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Plataforma excluída.'); onDeleted()
  }

  return <form className="two-col" onSubmit={save}>
    <div className="panel">
      <h3>Conta</h3>
      <label>Nome *<input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
      <div className="form-grid">
        <label>Situação<select value={f.status} onChange={e => setF({ ...f, status: e.target.value as Marketplace['status'] })}>
          {Object.entries(MKT_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
        <label>Conta em<select value={f.account_type} onChange={e => setF({ ...f, account_type: e.target.value })}>
          <option value="">Não definido</option><option value="cpf">CPF</option><option value="cnpj">CNPJ</option></select></label>
        <label>Custo de envio padrão (R$)<input inputMode="decimal" value={f.default_shipping_cost} onChange={e => setF({ ...f, default_shipping_cost: e.target.value })} /></label>
        <label>Taxas conferidas em<input type="date" value={f.fees_checked_on} onChange={e => setF({ ...f, fees_checked_on: e.target.value })} /></label>
      </div>
      <label>Link da sua loja na plataforma<input value={f.store_url} onChange={e => setF({ ...f, store_url: e.target.value })} placeholder="https://..." /></label>
      <label>Fonte das taxas<input value={f.fees_source} onChange={e => setF({ ...f, fees_source: e.target.value })} /></label>
      <label>Observações<textarea rows={3} value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} /></label>
      <div className="row-actions"><button className="btn btn-primary" disabled={busy}>Salvar</button>
        <button type="button" className="btn btn-danger-outline" onClick={remove}>Excluir plataforma</button></div>
    </div>
    <div className="panel">
      <h3>Conexão para receber os pedidos</h3>
      {!help && <p className="muted">Esta plataforma não tem integração automática. Lance os pedidos dela em Pedidos.</p>}
      {help && <>
        {m.connected
          ? <p><span className="status st-green">Conectada</span> {m.seller_name ?? ''}{m.connected_at ? ` desde ${fmtDate(m.connected_at)}` : ''}</p>
          : <><p className="muted small">Faça uma vez, com a sua conta de vendedor já aberta:</p>
            <ol className="small">{help.steps.map(s => <li key={s}>{s}</li>)}</ol></>}
        <label>Endereço de retorno (Redirect URL)<input value={f.redirect_uri} onChange={e => setF({ ...f, redirect_uri: e.target.value })} />
          <span className="muted small">Cole exatamente este endereço no app da plataforma.</span></label>
        <label>{help.idLabel}<input value={f.app_id} onChange={e => setF({ ...f, app_id: e.target.value })} autoComplete="off" /></label>
        <label>{help.secretLabel}<input type="password" value={f.app_secret} onChange={e => setF({ ...f, app_secret: e.target.value })} autoComplete="new-password"
          placeholder={m.has_secret ? 'Guardada. Preencha só para trocar.' : ''} /></label>
        <div className="row-actions">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={connect}>{m.connected ? 'Conectar de novo' : 'Conectar conta'}</button>
          {m.connected && <button type="button" className="btn btn-outline" onClick={disconnect}>Desconectar</button>}
        </div>
        <p className="muted small">Ao conectar, você entra na sua conta do {m.name} e autoriza o app. A chave secreta e o acesso ficam guardados no banco, visíveis só para o administrador.</p>
      </>}
    </div>
  </form>
}

function NewMarketplace({ count, onClose, onSaved }: { count: number; onClose: () => void; onSaved: (id: string) => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    const n = name.trim()
    if (!n) return setError('Informe o nome.')
    const slug = n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'plataforma'
    setBusy(true)
    const { data, error } = await supabase.from('marketplaces').insert({ name: n, slug, position: count + 1, provider: 'manual' }).select('id').single()
    setBusy(false)
    if (error) return setError(error.code === '23505' ? 'Já existe uma plataforma com esse nome.' : friendlyError(error))
    onSaved(data.id)
  }
  return <Modal onClose={onClose} busy={busy} onSubmit={submit} narrow>
    <h3>Nova plataforma</h3>
    <label>Nome *<input value={name} onChange={e => setName(e.target.value)} placeholder="Ex.: Amazon, Elo7, Magalu" autoFocus /></label>
    <p className="muted small">Depois cadastre as taxas dela. Pedidos dessa plataforma são lançados à mão em Pedidos.</p>
    {error && <div className="alert error">{error}</div>}
    <div className="modal-actions"><button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
      <button className="btn btn-primary" disabled={busy}>Criar</button></div>
  </Modal>
}

function Modal({ children, onClose, busy, onSubmit, narrow }: { children: ReactNode; onClose: () => void; busy: boolean; onSubmit: (e: FormEvent) => void; narrow?: boolean }) {
  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className={`modal ${narrow ? 'narrow' : ''}`} onSubmit={onSubmit}>{children}</form>
    </div>)
}
