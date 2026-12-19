// Ligação com as APIs do Mercado Livre, Shopee e TikTok Shop.
// Cada plataforma tem um "app de desenvolvedor" criado pelo dono da conta; as
// credenciais e os tokens ficam na tabela marketplaces (só o admin lê, via RLS).
// Os pedidos são convertidos para um formato único e gravados pelo banco
// (marketplace_ingest_orders), que decide o que vira pedido.
import { HttpError, type adminClient } from './supa'

type Db = ReturnType<typeof adminClient>

export interface Mkt {
  id: string; slug: string; name: string; provider: 'mercadolivre' | 'shopee' | 'tiktok' | 'manual'
  app_id: string | null; app_secret: string | null; redirect_uri: string | null; oauth_state: string | null
  access_token: string | null; refresh_token: string | null; token_expires_at: string | null
  seller_id: string | null; seller_name: string | null; last_sync_at: string | null; connected_at: string | null
}
export interface NormItem { external_item_id?: string; sku?: string; title: string; quantity: number; unit_price: number }
export interface NormOrder {
  external_id: string; status: string; created_at?: string; buyer: { ref?: string; name?: string; phone?: string }
  address?: string; fee?: number | null; items: NormItem[]
}
interface Tokens { access_token: string; refresh_token?: string | null; expires_at?: string | null; seller_id?: string | null; seller_name?: string | null }

const ML_API = 'https://api.mercadolibre.com'
const ML_AUTH = 'https://auth.mercadolivre.com.br/authorization'
const SHOPEE_HOST = 'https://partner.shopeemobile.com'
const TT_AUTH = 'https://auth.tiktok-shops.com'
const TT_API = 'https://open-api.tiktokglobalshop.com'

export async function loadMkt(db: Db, id: string): Promise<Mkt> {
  const rows = await db.req(`marketplaces?id=eq.${encodeURIComponent(id)}&select=*`) as Mkt[]
  if (!rows[0]) throw new HttpError(403, 'Plataforma não encontrada ou acesso negado.')
  return rows[0]
}
export async function saveMkt(db: Db, id: string, patch: Partial<Mkt> & Record<string, unknown>) {
  await db.req(`marketplaces?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) })
}
function need(m: Mkt) {
  if (m.provider === 'manual') throw new HttpError(400, 'Esta plataforma não tem integração automática.')
  if (!m.app_id || !m.app_secret || !m.redirect_uri) throw new HttpError(400, 'Preencha o ID, a chave secreta e o endereço de retorno do app antes de conectar.')
  return { appId: m.app_id, secret: m.app_secret, redirect: m.redirect_uri }
}

async function hmacHex(key: string, msg: string) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg))
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('')
}
async function getJson(r: Response, who: string) {
  const text = await r.text()
  let data: Record<string, unknown> = {}
  try { data = text ? JSON.parse(text) : {} } catch { /* resposta não-JSON */ }
  if (!r.ok) {
    const msg = (data.message ?? data.error_description ?? data.error ?? text.slice(0, 200)) as string
    throw new HttpError(502, `${who}: ${msg || r.status}`)
  }
  return data
}
const secs = () => Math.floor(Date.now() / 1000)
const iso = (s: number) => new Date(s * 1000).toISOString()

// ---------------------------------------------------------------------
// Link de autorização (o Brenner entra com a conta dele na plataforma)
// ---------------------------------------------------------------------
export async function authUrl(m: Mkt, state: string) {
  const { appId, secret, redirect } = need(m)
  if (m.provider === 'mercadolivre') {
    return `${ML_AUTH}?${new URLSearchParams({ response_type: 'code', client_id: appId, redirect_uri: redirect, state })}`
  }
  if (m.provider === 'shopee') {
    const path = '/api/v2/shop/auth_partner', ts = secs()
    const sign = await hmacHex(secret, `${appId}${path}${ts}`)
    const back = `${redirect}${redirect.includes('?') ? '&' : '?'}state=${state}`
    return `${SHOPEE_HOST}${path}?${new URLSearchParams({ partner_id: appId, timestamp: String(ts), sign, redirect: back })}`
  }
  return `${TT_AUTH}/oauth/authorize?${new URLSearchParams({ app_key: appId, state })}`
}

// ---------------------------------------------------------------------
// Troca o código pelo token (e renova)
// ---------------------------------------------------------------------
export async function exchangeCode(m: Mkt, code: string, shopId?: string): Promise<Tokens> {
  const { appId, secret, redirect } = need(m)
  if (m.provider === 'mercadolivre') {
    const d = await getJson(await fetch(`${ML_API}/oauth/token`, { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: appId, client_secret: secret, code, redirect_uri: redirect }) }), 'Mercado Livre')
    const token = String(d.access_token)
    const me = await getJson(await fetch(`${ML_API}/users/me`, { headers: { Authorization: `Bearer ${token}` } }), 'Mercado Livre')
    return { access_token: token, refresh_token: d.refresh_token as string, expires_at: iso(secs() + Number(d.expires_in ?? 21600)),
      seller_id: String(d.user_id ?? me.id), seller_name: String(me.nickname ?? '') }
  }
  if (m.provider === 'shopee') {
    if (!shopId) throw new HttpError(400, 'A Shopee não devolveu o número da loja (shop_id).')
    const d = await shopeePublic(m, '/api/v2/auth/token/get', { code, shop_id: Number(shopId), partner_id: Number(appId) })
    const t: Tokens = { access_token: String(d.access_token), refresh_token: d.refresh_token as string,
      expires_at: iso(secs() + Number(d.expire_in ?? 14400)), seller_id: shopId }
    try {
      const info = await shopeeShop({ ...m, access_token: t.access_token, seller_id: shopId }, 'GET', '/api/v2/shop/get_shop_info', {})
      t.seller_name = String(info.shop_name ?? '')
    } catch { /* nome é opcional */ }
    return t
  }
  const d = await ttAuth(m, '/api/v2/token/get', { auth_code: code, grant_type: 'authorized_code' })
  const t: Tokens = { access_token: String(d.access_token), refresh_token: d.refresh_token as string,
    expires_at: d.access_token_expire_in ? iso(Number(d.access_token_expire_in)) : null, seller_name: String(d.seller_name ?? '') }
  const shops = await ttCall({ ...m, access_token: t.access_token, seller_id: null }, 'GET', '/authorization/202309/shops', {})
  const shop = ((shops.shops as { cipher: string; name: string }[]) ?? [])[0]
  if (!shop) throw new HttpError(400, 'Nenhuma loja do TikTok Shop autorizada para este app.')
  t.seller_id = shop.cipher; t.seller_name = shop.name || t.seller_name
  return t
}

async function refresh(m: Mkt): Promise<Tokens> {
  const { appId, secret } = need(m)
  if (!m.refresh_token) throw new HttpError(400, 'Conexão expirada. Clique em Conectar conta de novo.')
  if (m.provider === 'mercadolivre') {
    const d = await getJson(await fetch(`${ML_API}/oauth/token`, { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: appId, client_secret: secret, refresh_token: m.refresh_token }) }), 'Mercado Livre')
    return { access_token: String(d.access_token), refresh_token: d.refresh_token as string, expires_at: iso(secs() + Number(d.expires_in ?? 21600)) }
  }
  if (m.provider === 'shopee') {
    const d = await shopeePublic(m, '/api/v2/auth/access_token/get', { refresh_token: m.refresh_token, shop_id: Number(m.seller_id), partner_id: Number(appId) })
    return { access_token: String(d.access_token), refresh_token: d.refresh_token as string, expires_at: iso(secs() + Number(d.expire_in ?? 14400)) }
  }
  const d = await ttAuth(m, '/api/v2/token/refresh', { refresh_token: m.refresh_token, grant_type: 'refresh_token' })
  return { access_token: String(d.access_token), refresh_token: d.refresh_token as string,
    expires_at: d.access_token_expire_in ? iso(Number(d.access_token_expire_in)) : null }
}

/** Token válido (renova se faltar menos de 10 minutos) */
export async function freshToken(db: Db, m: Mkt): Promise<Mkt> {
  if (!m.access_token) throw new HttpError(400, `Conta do ${m.name} não conectada.`)
  const exp = m.token_expires_at ? new Date(m.token_expires_at).getTime() : 0
  if (exp && exp - Date.now() > 10 * 60_000) return m
  const t = await refresh(m)
  await saveMkt(db, m.id, { access_token: t.access_token, refresh_token: t.refresh_token ?? m.refresh_token, token_expires_at: t.expires_at ?? null })
  return { ...m, access_token: t.access_token, refresh_token: t.refresh_token ?? m.refresh_token, token_expires_at: t.expires_at ?? null }
}

// ---------------------------------------------------------------------
// Shopee (Open Platform v2): assinatura HMAC-SHA256 com a partner key
// ---------------------------------------------------------------------
async function shopeePublic(m: Mkt, path: string, body: Record<string, unknown>) {
  const ts = secs()
  const sign = await hmacHex(m.app_secret!, `${m.app_id}${path}${ts}`)
  const q = new URLSearchParams({ partner_id: m.app_id!, timestamp: String(ts), sign })
  const d = await getJson(await fetch(`${SHOPEE_HOST}${path}?${q}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), 'Shopee')
  if (d.error) throw new HttpError(502, `Shopee: ${d.message || d.error}`)
  return d
}
async function shopeeShop(m: Mkt, method: 'GET' | 'POST', path: string, params: Record<string, string>) {
  const ts = secs()
  const sign = await hmacHex(m.app_secret!, `${m.app_id}${path}${ts}${m.access_token}${m.seller_id}`)
  const q = new URLSearchParams({ ...params, partner_id: m.app_id!, timestamp: String(ts), access_token: m.access_token!, shop_id: m.seller_id!, sign })
  const d = await getJson(await fetch(`${SHOPEE_HOST}${path}?${q}`, { method }), 'Shopee')
  if (d.error) throw new HttpError(502, `Shopee: ${d.message || d.error}`)
  return (d.response ?? d) as Record<string, unknown>
}

// ---------------------------------------------------------------------
// TikTok Shop (API 202309): assinatura HMAC-SHA256 com o app secret
// ---------------------------------------------------------------------
async function ttAuth(m: Mkt, path: string, params: Record<string, string>) {
  const q = new URLSearchParams({ app_key: m.app_id!, app_secret: m.app_secret!, ...params })
  const d = await getJson(await fetch(`${TT_AUTH}${path}?${q}`), 'TikTok Shop')
  if (d.code !== 0) throw new HttpError(502, `TikTok Shop: ${d.message ?? d.code}`)
  return d.data as Record<string, unknown>
}
export async function ttSign(secret: string, path: string, params: Record<string, string>, body: string) {
  const keys = Object.keys(params).filter(k => k !== 'sign' && k !== 'access_token').sort()
  const base = path + keys.map(k => k + params[k]).join('') + body
  return hmacHex(secret, secret + base + secret)
}
async function ttCall(m: Mkt, method: 'GET' | 'POST', path: string, params: Record<string, string>, body?: unknown) {
  const p: Record<string, string> = { ...params, app_key: m.app_id!, timestamp: String(secs()) }
  if (m.seller_id && !path.startsWith('/authorization/')) p.shop_cipher = m.seller_id
  const raw = body === undefined ? '' : JSON.stringify(body)
  p.sign = await ttSign(m.app_secret!, path, p, raw)
  const d = await getJson(await fetch(`${TT_API}${path}?${new URLSearchParams(p)}`, { method,
    headers: { 'Content-Type': 'application/json', 'x-tts-access-token': m.access_token! }, body: method === 'GET' ? undefined : raw }), 'TikTok Shop')
  if (d.code !== 0) throw new HttpError(502, `TikTok Shop: ${d.message ?? d.code}`)
  return (d.data ?? {}) as Record<string, unknown>
}

// ---------------------------------------------------------------------
// Pedidos recentes, já no formato único
// ---------------------------------------------------------------------
export async function fetchOrders(m: Mkt, since: Date): Promise<NormOrder[]> {
  if (m.provider === 'mercadolivre') return mlOrders(m, since)
  if (m.provider === 'shopee') return shopeeOrders(m, since)
  return tiktokOrders(m, since)
}

interface MlOrder {
  id: number; status: string; date_created: string
  buyer?: { id?: number; nickname?: string; first_name?: string; last_name?: string }
  order_items: { item: { id: string; title: string; seller_sku?: string | null }; quantity: number; unit_price: number; sale_fee?: number }[]
}
export function mlStatus(s: string) { return s === 'paid' ? 'pago' : s === 'cancelled' || s === 'invalid' ? 'cancelado' : s === 'payment_required' || s === 'payment_in_process' || s === 'confirmed' ? 'pendente' : s }
export function mlNormalize(o: MlOrder): NormOrder {
  const b = o.buyer ?? {}
  const name = [b.first_name, b.last_name].filter(Boolean).join(' ') || b.nickname
  return {
    external_id: String(o.id), status: mlStatus(o.status), created_at: o.date_created,
    buyer: { ref: b.id ? String(b.id) : undefined, name: name ? `${name}${b.nickname && name !== b.nickname ? ` (${b.nickname})` : ''}` : undefined },
    fee: Math.round(o.order_items.reduce((s, i) => s + (i.sale_fee ?? 0) * i.quantity, 0) * 100) / 100,
    items: o.order_items.map(i => ({ external_item_id: i.item.id, sku: i.item.seller_sku ?? undefined, title: i.item.title, quantity: i.quantity, unit_price: i.unit_price })),
  }
}
async function mlOrders(m: Mkt, since: Date) {
  const out: NormOrder[] = []
  for (let offset = 0; offset < 500; offset += 50) {
    const q = new URLSearchParams({ seller: m.seller_id!, sort: 'date_desc', limit: '50', offset: String(offset), 'order.date_created.from': since.toISOString() })
    const d = await getJson(await fetch(`${ML_API}/orders/search?${q}`, { headers: { Authorization: `Bearer ${m.access_token}` } }), 'Mercado Livre')
    const res = (d.results as MlOrder[]) ?? []
    out.push(...res.map(mlNormalize))
    if (res.length < 50) break
  }
  return out
}

interface ShopeeOrder {
  order_sn: string; order_status: string; create_time: number; buyer_user_id?: number; buyer_username?: string
  recipient_address?: { name?: string; phone?: string; full_address?: string }
  item_list?: { item_id: number; item_name: string; item_sku?: string; model_sku?: string; model_quantity_purchased: number; model_discounted_price: number }[]
}
export function shopeeStatus(s: string) { return s === 'UNPAID' ? 'pendente' : s === 'CANCELLED' || s === 'IN_CANCEL' ? 'cancelado' : 'pago' }
export function shopeeNormalize(o: ShopeeOrder): NormOrder {
  const a = o.recipient_address ?? {}
  return {
    external_id: o.order_sn, status: shopeeStatus(o.order_status), created_at: iso(o.create_time),
    buyer: { ref: o.buyer_user_id ? String(o.buyer_user_id) : undefined, name: a.name || o.buyer_username, phone: a.phone },
    address: a.full_address, fee: null,
    items: (o.item_list ?? []).map(i => ({ external_item_id: String(i.item_id), sku: i.model_sku || i.item_sku || undefined,
      title: i.item_name, quantity: i.model_quantity_purchased, unit_price: i.model_discounted_price })),
  }
}
async function shopeeOrders(m: Mkt, since: Date) {
  const from = Math.max(Math.floor(since.getTime() / 1000), secs() - 15 * 86400 + 60)  // a Shopee aceita no máximo 15 dias
  const sns: string[] = []
  let cursor = ''
  for (let page = 0; page < 10; page++) {
    const d = await shopeeShop(m, 'GET', '/api/v2/order/get_order_list', { time_range_field: 'create_time', time_from: String(from), time_to: String(secs()), page_size: '100', cursor })
    sns.push(...((d.order_list as { order_sn: string }[]) ?? []).map(o => o.order_sn))
    if (!d.more) break
    cursor = String(d.next_cursor ?? '')
  }
  const out: NormOrder[] = []
  for (let i = 0; i < sns.length; i += 50) {
    const d = await shopeeShop(m, 'GET', '/api/v2/order/get_order_detail', { order_sn_list: sns.slice(i, i + 50).join(','),
      response_optional_fields: 'buyer_user_id,buyer_username,recipient_address,item_list,total_amount' })
    out.push(...((d.order_list as ShopeeOrder[]) ?? []).map(shopeeNormalize))
  }
  return out
}

interface TtOrder {
  id: string; status: string; create_time: number; user_id?: string
  recipient_address?: { name?: string; phone_number?: string; full_address?: string }
  line_items?: { product_id: string; sku_id?: string; seller_sku?: string; product_name: string; sale_price: string }[]
}
export function ttStatus(s: string) { return s === 'UNPAID' ? 'pendente' : s === 'CANCELLED' ? 'cancelado' : 'pago' }
export function ttNormalize(o: TtOrder): NormOrder {
  // o TikTok manda uma linha por unidade: agrupa por produto/SKU
  const grouped = new Map<string, NormItem>()
  for (const l of o.line_items ?? []) {
    const key = `${l.product_id}|${l.sku_id ?? ''}|${l.sale_price}`
    const g = grouped.get(key)
    if (g) g.quantity += 1
    else grouped.set(key, { external_item_id: l.product_id, sku: l.seller_sku || undefined, title: l.product_name, quantity: 1, unit_price: Number(l.sale_price) })
  }
  const a = o.recipient_address ?? {}
  return {
    external_id: o.id, status: ttStatus(o.status), created_at: iso(o.create_time),
    buyer: { ref: o.user_id, name: a.name, phone: a.phone_number }, address: a.full_address, fee: null, items: [...grouped.values()],
  }
}
async function tiktokOrders(m: Mkt, since: Date) {
  const out: NormOrder[] = []
  let token = ''
  for (let page = 0; page < 10; page++) {
    const params: Record<string, string> = { page_size: '50' }
    if (token) params.page_token = token
    const d = await ttCall(m, 'POST', '/order/202309/orders/search', params, { create_time_ge: Math.floor(since.getTime() / 1000) })
    out.push(...((d.orders as TtOrder[]) ?? []).map(ttNormalize))
    token = String(d.next_page_token ?? '')
    if (!token) break
  }
  return out
}
