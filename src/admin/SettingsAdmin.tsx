import { useEffect, useState, type FormEvent } from 'react'
import { supabase, friendlyError } from '../lib/supabase'
import type { BusinessSettings, StoreSettings } from '../lib/types'
import { parseNumber } from '../lib/format'
import { useToast } from '../components/Toast'
import { invalidateStoreSettings } from '../lib/useStoreSettings'
import InstagramSettings from './InstagramSettings'
import ShippingSettings from './ShippingSettings'
import PaymentSettings from './PaymentSettings'
import PixelSettings from './PixelSettings'

type Form = Record<string, string>

const STORE_FIELDS: [keyof StoreSettings, string][] = [
  ['store_name', 'Nome da loja'], ['company_name', 'Empresa'], ['whatsapp', 'WhatsApp da loja (com DDD)'],
  ['instagram', 'Instagram (sem @)'], ['email', 'E-mail da loja'], ['tagline', 'Frase de destaque da loja'],
]
const PIX_FIELDS: [keyof BusinessSettings, string][] = [
  ['pix_key', 'Chave PIX'], ['pix_holder', 'Titular'], ['pix_bank', 'Banco'], ['pix_city', 'Cidade do titular (para o QR Code)'],
]
const COST_FIELDS: [keyof BusinessSettings, string][] = [
  ['filament_price_kg', 'Preço do filamento (R$/kg)'], ['energy_price_kwh', 'Energia (R$/kWh)'],
  ['printer_power_w', 'Consumo da impressora (W)'], ['printer_price', 'Valor da impressora (R$)'],
  ['printer_life_hours', 'Vida útil estimada (horas)'], ['default_margin_pct', 'Margem de lucro padrão (%)'],
]
const NUMERIC = new Set(COST_FIELDS.map(f => f[0] as string))

export default function SettingsAdmin() {
  const toast = useToast()
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    Promise.all([
      supabase.from('store_settings').select('*').eq('id', 1).single(),
      supabase.from('business_settings').select('*').eq('id', 1).single(),
    ]).then(([s, b]) => {
      if (s.error || b.error) return toast(friendlyError(s.error ?? b.error), 'error')
      const f: Form = {}
      for (const [k, v] of Object.entries({ ...s.data, ...b.data }).filter(([k]) => k !== 'show_instagram')) f[k] = v == null ? '' : String(v).replace(NUMERIC.has(k) ? '.' : '\u0000', ',')
      setForm(f)
    })
  }, [])

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!form) return
    const store: Record<string, unknown> = {}
    for (const [k] of STORE_FIELDS) store[k] = form[k].trim() || (k === 'tagline' || k === 'email' ? null : form[k])
    const biz: Record<string, unknown> = {}
    for (const [k] of PIX_FIELDS) biz[k] = form[k].trim() || null
    for (const [k, label] of COST_FIELDS) {
      const n = parseNumber(form[k])
      if (Number.isNaN(n) || n < 0) return toast(`Valor inválido em "${label}".`, 'error')
      biz[k] = n
    }
    for (const k of ['store_name', 'company_name', 'whatsapp', 'instagram', 'pix_holder', 'pix_bank', 'pix_city'])
      if (!String((store[k] ?? biz[k]) ?? '').trim()) return toast('Preencha os campos obrigatórios.', 'error')
    setBusy(true)
    const [a, b] = await Promise.all([
      supabase.from('store_settings').update(store).eq('id', 1),
      supabase.from('business_settings').update(biz).eq('id', 1),
    ])
    setBusy(false)
    if (a.error || b.error) return toast(friendlyError(a.error ?? b.error), 'error')
    invalidateStoreSettings()
    toast('Configurações salvas.')
  }

  if (!form) return <p className="muted">Carregando...</p>
  const field = ([k, label]: [string, string]) => (
    <label key={k}>{label}
      <input value={form[k]} inputMode={NUMERIC.has(k) ? 'decimal' : undefined} onChange={e => setForm({ ...form, [k]: e.target.value })} />
    </label>)

  return (<>
    <form onSubmit={save}>
      <div className="page-head"><h1>Configurações</h1>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button></div>
      <fieldset className="panel"><legend>Loja</legend><div className="form-grid">{STORE_FIELDS.map(field)}</div></fieldset>
      <fieldset className="panel"><legend>PIX (usado nas cobranças)</legend><div className="form-grid">{PIX_FIELDS.map(field)}</div>
        <p className="muted small">Chave de telefone no formato +55DDDNÚMERO, por exemplo +5531999999999.</p></fieldset>
      <fieldset className="panel"><legend>Custos padrão da precificação</legend><div className="form-grid">{COST_FIELDS.map(field)}</div></fieldset>
      <InstagramSettings />
    </form>
    <PaymentSettings />
    <ShippingSettings />
    <PixelSettings />
  </>)
}
