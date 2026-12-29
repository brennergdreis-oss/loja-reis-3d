/**
 * Pixel da Meta: visita, produto visto, carrinho, início do pagamento e compra.
 * O ID vem do Gestor (store_settings.meta_pixel_id); sem ID, nada é carregado nem enviado.
 *
 * As páginas do cliente (/pedido/<token>, /depoimento/<token>, /acompanhar) têm no endereço um
 * código que abre os dados da compra. O script da Meta envia sempre o endereço da página, então
 * nessas páginas ele não é usado: a compra sai por uma imagem, com o endereço sem o código.
 */
interface Fbq { (...a: unknown[]): void; callMethod?: (...a: unknown[]) => void; queue: unknown[]; push: unknown; loaded: boolean; version: string; disablePushState?: boolean }
declare global { interface Window { fbq?: Fbq; _fbq?: Fbq } }

export interface PixelItem { product_id: string; qty: number; price: number }

const PRIVATE = /^\/(pedido|depoimento|acompanhar|minhas-encomendas|gestor)(\/|$)/
const PENDING = 'reis3d.pixel-compras'

let pixelId: string | null | undefined // undefined = configurações ainda não chegaram
let waiting: ((id: string) => void)[] = []
let lastPage = ''

/** Chamado quando as configurações da loja chegam. */
export function configurePixel(id: string | null) {
  pixelId = id && /^\d{10,20}$/.test(id) ? id : null
  const run = waiting
  waiting = []
  if (pixelId) for (const f of run) f(pixelId)
}

function whenReady(f: (id: string) => void) {
  if (pixelId) f(pixelId)
  else if (pixelId === undefined && waiting.length < 20) waiting.push(f)
}

function loadScript(id: string): Fbq {
  if (window.fbq) return window.fbq
  const n = function (...a: unknown[]) { if (n.callMethod) n.callMethod(...a); else n.queue.push(a) } as Fbq
  n.queue = []; n.push = n; n.loaded = true; n.version = '2.0'
  n.disablePushState = true // as visitas são enviadas por trackPage, só nas páginas públicas
  window.fbq = n; window._fbq = n
  const s = document.createElement('script')
  s.async = true; s.src = 'https://connect.facebook.net/en_US/fbevents.js'
  document.head.appendChild(s)
  n('set', 'autoConfig', false, id) // não envia cliques em botões nem dados da página sozinho
  n('init', id)
  return n
}

function track(event: string, data?: Record<string, unknown>) {
  whenReady(id => {
    if (PRIVATE.test(window.location.pathname)) return
    loadScript(id)('track', event, ...(data ? [data] : []))
  })
}

const round = (n: number) => Math.round(n * 100) / 100
// os ids são os mesmos do catálogo da Meta (/catalogo-meta.csv)
const payload = (items: PixelItem[]) => ({
  content_type: 'product',
  content_ids: [...new Set(items.map(i => i.product_id))],
  contents: items.map(i => ({ id: i.product_id, quantity: i.qty })),
  num_items: items.reduce((s, i) => s + i.qty, 0),
  value: round(items.reduce((s, i) => s + i.qty * i.price, 0)),
  currency: 'BRL',
})

export function trackPage(path: string) {
  if (path === lastPage) return
  lastPage = path
  track('PageView')
}
export const trackView = (i: PixelItem) => track('ViewContent', payload([i]))
export const trackAddToCart = (i: PixelItem) => track('AddToCart', payload([i]))
export const trackCheckout = (items: PixelItem[]) => track('InitiateCheckout', payload(items))

function pending(): Record<string, PixelItem[]> {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING) ?? '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch { return {} }
}
function savePending(v: Record<string, PixelItem[]>) {
  try { localStorage.setItem(PENDING, JSON.stringify(Object.fromEntries(Object.entries(v).slice(-10)))) } catch { /* sem armazenamento */ }
}

/** Pedido registrado no site: guarda os itens para avisar a compra só quando o pagamento for confirmado. */
export function expectPurchase(token: string, items: PixelItem[]) {
  savePending({ ...pending(), [token]: items.map(({ product_id, qty, price }) => ({ product_id, qty, price })) })
}

const cookie = (name: string) => document.cookie.split('; ').find(c => c.startsWith(name + '='))?.slice(name.length + 1)

/** Pagamento confirmado. Envia uma vez só, e só para compra feita no site por este aparelho. */
export function trackPurchase(token: string, order: number, total: number) {
  whenReady(id => {
    const all = pending()
    const items = all[token]
    if (!items) return
    delete all[token]
    savePending(all)
    const q = new URLSearchParams({ id, ev: 'Purchase', dl: `${window.location.origin}/pedido`, rl: '', if: 'false', ts: String(Date.now()), eid: `pedido-${order}` })
    for (const [k, v] of Object.entries({ ...payload(items), value: round(total), order_id: String(order) }))
      q.set(`cd[${k}]`, typeof v === 'object' ? JSON.stringify(v) : String(v))
    for (const k of ['fbp', 'fbc']) { const v = cookie('_' + k); if (v) q.set(k, v) } // liga a compra ao clique no anúncio
    const img = new Image()
    img.referrerPolicy = 'origin'
    img.src = `https://www.facebook.com/tr/?${q}`
  })
}
