import { supabase } from './supabase'

export interface Marketplace {
  id: string; slug: string; name: string; position: number; provider: 'mercadolivre' | 'shopee' | 'tiktok' | 'manual'
  status: 'preparacao' | 'ativo' | 'pausado'; account_type: 'cpf' | 'cnpj' | null; store_url: string | null
  default_shipping_cost: number; fees_checked_on: string | null; fees_source: string | null; notes: string | null
  app_id: string | null; redirect_uri: string | null; seller_id: string | null; seller_name: string | null
  connected_at: string | null; last_sync_at: string | null; last_error: string | null; has_secret: boolean; connected: boolean
  token_expires_at: string | null
}
export interface FeeRule {
  id: string; marketplace_id: string; position: number; label: string; listing_type: string | null; category: string | null
  price_min: number; price_max: number | null; pct: number; fixed_fee: number; max_fee: number | null; notes: string | null
}
export interface Listing {
  id: string; marketplace_id: string; product_id: string; listing_type: string | null; category: string | null; price: number
  shipping_cost: number | null; extra_cost: number; status: 'rascunho' | 'publicado' | 'pausado'; external_id: string | null
  sku: string | null; url: string | null; notes: string | null
}
export interface ListingV extends Listing {
  product_name: string; store_price: number; marketplace_name: string; shipping_used: number; fee: number; tax: number
  cost: number | null; profit: number; store_profit: number
}

export const MKT_STATUS: Record<Marketplace['status'], { label: string; cls: string }> = {
  preparacao: { label: 'Em preparação', cls: 'st-gray' }, ativo: { label: 'Vendendo', cls: 'st-green' }, pausado: { label: 'Pausado', cls: 'st-yellow' },
}
export const LISTING_STATUS: Record<Listing['status'], string> = { rascunho: 'Rascunho', publicado: 'Publicado', pausado: 'Pausado' }
export const PROVIDER_HELP: Record<Exclude<Marketplace['provider'], 'manual'>, { idLabel: string; secretLabel: string; steps: string[] }> = {
  mercadolivre: {
    idLabel: 'App ID (client_id)', secretLabel: 'Chave secreta (client_secret)',
    steps: [
      'Entre em developers.mercadolivre.com.br com a sua conta do Mercado Livre e clique em "Criar aplicação".',
      'Nome: Loja Reis 3D. Em "URI de redirect", cole o Endereço de retorno abaixo. Marque as permissões de pedidos (orders) e "offline_access".',
      'Copie o App ID e a Chave secreta para os campos abaixo, salve e clique em Conectar conta.',
    ],
  },
  shopee: {
    idLabel: 'Partner ID', secretLabel: 'Partner Key',
    steps: [
      'Entre em open.shopee.com com a conta da loja e cadastre-se como desenvolvedor (tipo: vendedor com sistema próprio).',
      'Crie um app do tipo "ERP System"/"Seller In-house System" e, em Redirect URL, cole o Endereço de retorno abaixo. A Shopee analisa o app antes de liberar.',
      'Com o app liberado (Live), copie o Partner ID e a Partner Key para os campos abaixo, salve e clique em Conectar conta.',
    ],
  },
  tiktok: {
    idLabel: 'App key', secretLabel: 'App secret',
    steps: [
      'Entre em partner.tiktokshop.com (Partner Center) com a conta da loja e crie um app "Custom app" para o Brasil.',
      'Em Redirect URL, cole o Endereço de retorno abaixo e ative o acesso a pedidos (Order).',
      'Copie o App key e o App secret para os campos abaixo, salve e clique em Conectar conta.',
    ],
  },
}

const r2 = (n: number) => Math.round(n * 100) / 100

/** Mesmas regras do banco (marketplace_fee): soma das regras que valem para o tipo, a categoria e o preço. */
export function feeFor(rules: FeeRule[], listingType: string | null, category: string | null, price: number) {
  return r2(rules.filter(r => (r.listing_type == null || r.listing_type === listingType) && (r.category == null || r.category === category)
    && price >= Number(r.price_min) && (r.price_max == null || price < Number(r.price_max)))
    .reduce((s, r) => { const f = r2(price * Number(r.pct) / 100 + Number(r.fixed_fee)); return s + (r.max_fee == null ? f : Math.min(f, Number(r.max_fee))) }, 0))
}
export interface Sim { price: number; shipping: number; extra: number; cost: number; taxPct: number }
export function profitFor(rules: FeeRule[], lt: string | null, cat: string | null, s: Sim) {
  const fee = feeFor(rules, lt, cat, s.price)
  const tax = r2(s.price * s.taxPct / 100)
  return { fee, tax, profit: r2(s.price - fee - s.shipping - s.extra - s.cost - tax) }
}
/** Menor preço terminado em ,90 com lucro >= alvo (mesmo cálculo de marketplace_suggest_price). */
export function suggestPrice(rules: FeeRule[], lt: string | null, cat: string | null, s: Omit<Sim, 'price'>, target: number) {
  for (let n = 0; n < 5000; n++) {
    const price = n + 0.9
    if (profitFor(rules, lt, cat, { ...s, price }).profit >= target) return price
  }
  return null
}

export async function mktCall<T = Record<string, unknown>>(path: 'auth-url' | 'connect' | 'sync', body: unknown): Promise<T> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Faça login novamente.')
  let r: Response
  try {
    r = await fetch(`/api/marketplaces/${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  } catch { throw new Error('Sem conexão com o servidor.') }
  const out = await r.json().catch(() => ({ ok: false, error: 'Integração indisponível (só funciona no site publicado).' }))
  if (!r.ok || !out.ok) throw new Error(out.error || 'Erro na integração com a plataforma.')
  return out as T
}
export const returnUrl = () => `${window.location.origin}/gestor/marketplaces/retorno`
