import { useEffect, useState, type FormEvent } from 'react'
import { supabase, friendlyError } from '../lib/supabase'
import { money, parseNumber } from '../lib/format'
import { fmtDateTime } from '../lib/labels'
import { fmtCep, shipDays, shipLabel, type ShipOption } from '../lib/cart'
import { useToast } from '../components/Toast'

interface Settings {
  enabled: boolean; nearby_enabled: boolean; me_token: string | null; sandbox: boolean; origin_cep: string | null
  default_weight_g: number; packaging_g: number; default_length_cm: number; default_width_cm: number; default_height_cm: number
  free_min: number | null; free_states: string[]; local_free_min: number | null; local_cep_from: string; local_cep_to: string; local_label: string
  declare_value: boolean; extra_days: number; extra_fee: number; pickup_enabled: boolean; pickup_label: string
  last_quote_at: string | null; last_error: string | null
}
const NUM: [keyof Settings, string][] = [
  ['extra_days', 'Dias de produção (somados ao prazo)'], ['extra_fee', 'Taxa de embalagem somada ao frete (R$)'],
  ['default_weight_g', 'Peso padrão do pacote (g)'], ['packaging_g', 'Peso da embalagem (g)'],
  ['default_length_cm', 'Comprimento padrão da caixa (cm)'], ['default_width_cm', 'Largura padrão (cm)'], ['default_height_cm', 'Altura padrão (cm)'],
]

/** Frete no carrinho pelo Melhor Envio: token, CEP de origem e pacote padrão. */
export default function ShippingSettings() {
  const toast = useToast()
  const [s, setS] = useState<Settings | null>(null)
  const [f, setF] = useState<Record<string, string>>({})
  const [flags, setFlags] = useState({ enabled: false, sandbox: false, declare_value: true, pickup_enabled: true, nearby_enabled: true })
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [testCep, setTestCep] = useState('')
  const [test, setTest] = useState<{ options: ShipOption[]; error?: string } | null>(null)

  async function load() {
    const { data, error } = await supabase.from('shipping_settings').select('*').eq('id', 1).single()
    if (error) return toast(friendlyError(error), 'error')
    const d = data as Settings
    setS(d)
    const form: Record<string, string> = { origin_cep: d.origin_cep ? fmtCep(d.origin_cep) : '', pickup_label: d.pickup_label,
      free_min: d.free_min == null ? '' : String(d.free_min).replace('.', ','), local_free_min: d.local_free_min == null ? '' : String(d.local_free_min).replace('.', ','),
      free_states: d.free_states.join(', '), local_cep_from: fmtCep(d.local_cep_from), local_cep_to: fmtCep(d.local_cep_to), local_label: d.local_label }
    for (const [k] of NUM) form[k] = String(d[k]).replace('.', ',')
    setF(form)
    setFlags({ enabled: d.enabled, sandbox: d.sandbox, declare_value: d.declare_value, pickup_enabled: d.pickup_enabled, nearby_enabled: d.nearby_enabled })
  }
  useEffect(() => { load() }, [])

  async function save(e: FormEvent) {
    e.preventDefault()
    const cep = (f.origin_cep ?? '').replace(/\D/g, '')
    if (cep && cep.length !== 8) return toast('CEP de origem inválido.', 'error')
    const row: Record<string, unknown> = { ...flags, origin_cep: cep || null, pickup_label: f.pickup_label.trim() || 'Retirar na loja' }
    for (const [k, label] of NUM) {
      const n = parseNumber(f[k])
      if (Number.isNaN(n) || n < 0) return toast(`Valor inválido em "${label}".`, 'error')
      row[k] = ['extra_days', 'default_weight_g', 'packaging_g'].includes(k) ? Math.round(n) : n
    }
    for (const [k, label] of [['free_min', 'Frete grátis a partir de'], ['local_free_min', 'Motoboy grátis a partir de']] as const) {
      if (!f[k].trim()) { row[k] = null; continue }
      const n = parseNumber(f[k])
      if (Number.isNaN(n) || n < 0) return toast(`Valor inválido em "${label}".`, 'error')
      row[k] = n
    }
    const states = f.free_states.toUpperCase().split(/[^A-Z]+/).filter(Boolean)
    if (states.some(x => x.length !== 2)) return toast('Estados do frete grátis: use as siglas, ex.: MG, SP, RJ, ES.', 'error')
    row.free_states = [...new Set(states)]
    const from = f.local_cep_from.replace(/\D/g, ''), to = f.local_cep_to.replace(/\D/g, '')
    if (from.length !== 8 || to.length !== 8 || from > to) return toast('Faixa de CEP da entrega local inválida.', 'error')
    row.local_cep_from = from; row.local_cep_to = to
    row.local_label = f.local_label.trim() || 'Entrega por motoboy'
    if (token.trim()) row.me_token = token.trim()
    if (row.enabled && !(token.trim() || s?.me_token)) return toast('Cole o token do Melhor Envio para ligar o frete.', 'error')
    if (row.enabled && !cep) return toast('Informe o CEP de onde as encomendas saem.', 'error')
    setBusy(true)
    const { error } = await supabase.from('shipping_settings').update(row).eq('id', 1)
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    setToken('')
    toast('Frete salvo.')
    load()
  }

  async function runTest() {
    const { data: prods } = await supabase.from('products').select('id').eq('published', true).limit(1)
    if (!prods?.length) return toast('Cadastre um produto publicado para testar.', 'error')
    const { data, error } = await supabase.rpc('frete_cotar', { p_cep: testCep, p_items: [{ product_id: prods[0].id, qty: 1 }] })
    if (error) return toast(friendlyError(error), 'error')
    const r = data as { ok: boolean; options?: ShipOption[]; error?: string }
    setTest({ options: r.options ?? [], error: r.error })
    load()
  }

  if (!s) return null
  const num = ([k, label]: [keyof Settings, string]) => (
    <label key={k}>{label}<input inputMode="decimal" value={f[k] ?? ''} onChange={e => setF({ ...f, [k]: e.target.value })} /></label>)
  const check = (k: keyof typeof flags, label: string) => (
    <label className="check"><input type="checkbox" checked={flags[k]} onChange={e => setFlags({ ...flags, [k]: e.target.checked })} /> {label}</label>)

  return (
    <form className="panel" onSubmit={save}>
      <div className="page-head"><h2>Frete no carrinho (Melhor Envio)</h2>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar frete'}</button></div>
      <p className="muted small">
        O cliente digita o CEP no carrinho e vê Correios (PAC, SEDEX, Mini Envios), Loggi, J&amp;T, Jadlog e outras, com preço e prazo,
        a mais barata primeiro. A escolha vai na mensagem do WhatsApp. Depois você gera a etiqueta no próprio Melhor Envio.
      </p>
      <div className="form-grid">
        <label>Token do Melhor Envio {s.me_token ? <span className="tag tag-green">salvo</span> : <span className="tag tag-red">falta</span>}
          <input type="password" autoComplete="off" placeholder={s.me_token ? 'Cole um novo só para trocar' : 'Cole aqui o token'} value={token} onChange={e => setToken(e.target.value)} />
        </label>
        <label>CEP de onde as encomendas saem<input inputMode="numeric" placeholder="00000-000" value={f.origin_cep ?? ''} onChange={e => setF({ ...f, origin_cep: e.target.value })} /></label>
        {NUM.map(num)}
        <label>Frete grátis a partir de (R$, vazio = não oferece)<input inputMode="decimal" value={f.free_min ?? ''} onChange={e => setF({ ...f, free_min: e.target.value })} /></label>
        <label>Estados com frete grátis<input placeholder="MG, SP, RJ, ES" value={f.free_states ?? ''} onChange={e => setF({ ...f, free_states: e.target.value })} /></label>
        <label>Motoboy grátis a partir de (R$, vazio = não oferece)<input inputMode="decimal" value={f.local_free_min ?? ''} onChange={e => setF({ ...f, local_free_min: e.target.value })} /></label>
        <label>CEPs do motoboy: de<input inputMode="numeric" value={f.local_cep_from ?? ''} onChange={e => setF({ ...f, local_cep_from: e.target.value })} /></label>
        <label>até<input inputMode="numeric" value={f.local_cep_to ?? ''} onChange={e => setF({ ...f, local_cep_to: e.target.value })} /></label>
        <label>Nome da entrega por motoboy<input value={f.local_label ?? ''} onChange={e => setF({ ...f, local_label: e.target.value })} /></label>
        <label>Nome da retirada<input value={f.pickup_label ?? ''} onChange={e => setF({ ...f, pickup_label: e.target.value })} /></label>
      </div>
      <div className="form-grid">
        {check('enabled', 'Mostrar o cálculo de frete no carrinho')}
        {check('pickup_enabled', 'Oferecer retirada grátis')}
        {check('nearby_enabled', 'Contagem, Betim e cidades próximas: motoboy com valor a combinar')}
        {check('declare_value', 'Declarar o valor dos produtos (seguro)')}
        {check('sandbox', 'Token do ambiente de testes (sandbox)')}
      </div>
      <p className="muted small">
        Como gerar o token: entre em melhorenvio.com.br, vá em Integrações → Permissões de acesso → Gerar novo token, marque a permissão <b>shipping-calculate</b> e copie o token. Ele fica guardado só no banco da loja.
        Frete grátis: a partir do valor, a opção mais barata sai grátis nos estados escolhidos. Nos CEPs do motoboy (padrão: Belo Horizonte),
        a partir do valor aparece a entrega por motoboy grátis, que você combina. O carrinho mostra "Faltam R$ X para o frete grátis".
        Peso e medidas de cada peça podem ser informados no produto; sem isso, uso o filamento da ficha + a embalagem, ou o pacote padrão.
      </p>
      {s.last_error && <p className="alert error small">Último erro: {s.last_error}</p>}
      {s.last_quote_at && <p className="muted small">Última cotação certa: {fmtDateTime(s.last_quote_at)}</p>}
      <div className="cart-cep" style={{ maxWidth: 420 }}>
        <label>Testar com um CEP<input inputMode="numeric" placeholder="CEP de destino" value={testCep} onChange={e => setTestCep(e.target.value)} /></label>
        <button type="button" className="btn btn-outline" onClick={runTest}>Testar</button>
      </div>
      {test && (test.options.length === 0
        ? <p className="alert error small">{test.error ?? 'Sem opções.'}</p>
        : <ul className="small">{test.options.map(o => <li key={o.id}>{shipLabel(o)}: {o.price > 0 ? money(o.price) : 'grátis'}{o.days != null ? `, ${shipDays(o.days)}` : ''}</li>)}</ul>)}
    </form>
  )
}
