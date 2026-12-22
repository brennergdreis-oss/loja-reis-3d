// Vitrine no WhatsApp: menu de categorias (mensagem de lista) e, ao tocar numa categoria,
// os produtos dela em carrossel (mensagem interativa "carousel" da Cloud API): cartões com foto,
// nome, preço e um botão com o nome do produto, que o cliente passa para o lado e toca para escolher.
// Limites da Meta: 2 a 10 cartões por mensagem, texto do cartão até 160 caracteres,
// botão até 20 caracteres, todos os cartões com o mesmo tipo de botão.
import { GRAPH_FB, HttpError, SUPA_KEY, SUPA_URL, type Env } from './supa'

const MAX_CARDS = 10

export interface CarouselProduct {
  name: string; slug: string; price: number; available: boolean; image_path: string | null
  category: { name: string; sort_order: number | null } | null
}

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()

/** Produtos publicados com foto, na ordem das categorias (dados públicos do banco). */
export async function loadCarouselProducts(env: Env): Promise<CarouselProduct[]> {
  const base = env.SUPABASE_URL || SUPA_URL
  const key = env.SUPABASE_KEY || SUPA_KEY
  const r = await fetch(`${base}/rest/v1/products?select=name,slug,price,available,image_path,category:categories(name,sort_order)&published=eq.true&image_path=not.is.null&order=name`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } })
  if (!r.ok) throw new HttpError(502, `Banco: ${r.status}`)
  const list = await r.json() as CarouselProduct[]
  const order = (p: CarouselProduct) => p.category?.sort_order ?? 999
  return list.sort((a, b) => order(a) - order(b) || (a.category?.name ?? '').localeCompare(b.category?.name ?? '') || a.name.localeCompare(b.name))
}

/** Título do botão "Ver mais" (ex.: "Ver mais 2/3") e do botão que volta ao menu. Máx. 20 caracteres. */
export const MORE_RE = /^Ver mais (\d+)\/(\d+)$/
export const OTHER_CATEGORIES = 'Outras categorias'
/** Linha do menu que manda o catálogo em PDF. */
export const MENU_PDF = 'Catálogo em PDF'
const ROW_MAX = 24
const BUTTON_MAX = 20

export interface CategoryInfo { name: string; count: number; minPrice: number }

/** Categorias com produtos publicados, na ordem da loja. */
export function categories(products: CarouselProduct[]): CategoryInfo[] {
  const map = new Map<string, CategoryInfo>()
  for (const p of products) {
    const name = p.category?.name ?? 'Outros'
    const c = map.get(name) ?? { name, count: 0, minPrice: Infinity }
    c.count++
    c.minPrice = Math.min(c.minPrice, Number(p.price))
    map.set(name, c)
  }
  return [...map.values()]
}

/** Acha a categoria pelo texto que o cliente tocou no menu (título da linha, cortado em 24) ou digitou. */
export function findCategory(products: CarouselProduct[], text: string): string | null {
  const t = norm(text)
  if (!t) return null
  return categories(products).find(c => norm(c.name) === t || norm(c.name.slice(0, ROW_MAX)) === t)?.name ?? null
}

/** Páginas de até 10 produtos de uma categoria, de tamanhos parecidos (ex.: 16 = 8 + 8). */
export function categoryPages(products: CarouselProduct[], category: string): CarouselProduct[][] {
  const items = products.filter(p => (p.category?.name ?? 'Outros') === category)
  if (!items.length) return []
  const n = Math.ceil(items.length / MAX_CARDS)
  const size = Math.ceil(items.length / n)
  const pages: CarouselProduct[][] = []
  for (let i = 0; i < items.length; i += size) pages.push(items.slice(i, i + size))
  return pages
}

/** Menu de categorias (mensagem de lista: até 10 linhas, título até 24, descrição até 72). */
export function menuPayload(to: string, cats: CategoryInfo[], withPdf: boolean) {
  const rows = cats.slice(0, withPdf ? 9 : 10).map((c, i) => ({
    id: `cat_${i}`,
    title: c.name.slice(0, ROW_MAX),
    description: `${c.count} ${c.count === 1 ? 'produto' : 'produtos'} · a partir de ${brl(c.minPrice)}`.slice(0, 72),
  }))
  if (withPdf) rows.push({ id: 'pdf', title: MENU_PDF, description: 'Todos os produtos e preços num arquivo só' })
  return {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive',
    interactive: {
      type: 'list',
      header: { type: 'text', text: 'Catálogo Reis 3D' },
      body: { text: 'Escolha uma categoria para ver os produtos com foto e preço. Gostou de algum? É só tocar no botão dele que eu fecho o seu pedido aqui mesmo.' },
      footer: { text: 'reis3d.com.br' },
      action: { button: 'Ver categorias', sections: [{ title: 'Categorias', rows }] },
    },
  }
}

/** Botões depois dos cartões: "Ver mais k/n" (se houver) e "Outras categorias". */
export function moreButtonsPayload(to: string, category: string, page: number, total: number, remaining: number) {
  const buttons = [
    ...(page < total ? [{ type: 'reply', reply: { id: `mais_${page + 1}`, title: `Ver mais ${page + 1}/${total}` } }] : []),
    { type: 'reply', reply: { id: 'menu', title: OTHER_CATEGORIES } },
  ]
  const text = page < total
    ? `Tem mais ${remaining} ${remaining === 1 ? 'produto' : 'produtos'} de ${category}.`
    : 'Quer ver outra categoria?'
  return { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive', interactive: { type: 'button', body: { text }, action: { buttons } } }
}

/** Um produto só (carrossel exige 2 cartões): foto, texto e botão com o nome do produto. */
export function singlePayload(env: Env, to: string, p: CarouselProduct) {
  return {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive',
    interactive: {
      type: 'button',
      header: { type: 'image', image: { link: imageUrl(env, p.image_path ?? '') } },
      body: { text: cardText(p) },
      action: { buttons: [{ type: 'reply', reply: { id: `quero_${p.slug}`.slice(0, 256), title: buttonTitles([p])[0] } }] },
    },
  }
}

/**
 * Título do botão de cada cartão: o nome do produto (até 20 caracteres). O toque volta para o robô
 * como esse texto, então os títulos de uma mesma mensagem não podem se repetir.
 */
export function buttonTitles(products: CarouselProduct[]): string[] {
  const seen = new Set<string>()
  return products.map((p, i) => {
    let t = p.name.slice(0, BUTTON_MAX).trim()
    if (seen.has(t)) t = `${i + 1}. ${p.name}`.slice(0, BUTTON_MAX).trim()
    seen.add(t)
    return t
  })
}

const cardText = (p: CarouselProduct) =>
  `*${p.name}*`.slice(0, 120) + `\n${brl(Number(p.price))} · ${p.available ? 'Pronta entrega' : 'Sob encomenda'}`

export function imageUrl(env: Env, path: string): string {
  return `${env.SUPABASE_URL || SUPA_URL}/storage/v1/object/public/product-images/${path.split('/').map(encodeURIComponent).join('/')}`
}

/**
 * Carrossel de 2 a 10 produtos. Cada cartão tem um botão de resposta com o nome do produto:
 * o cliente escolhe ali mesmo e o robô fecha a venda na conversa (sem mandar ao site).
 * Formato da Meta: cartão com "type": "cta_url" e "action.buttons" de "quick_reply".
 */
export function carouselPayload(env: Env, to: string, title: string, products: CarouselProduct[]) {
  const titles = buttonTitles(products)
  return {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive',
    interactive: {
      type: 'carousel',
      body: { text: `*${title}*\nPasse para o lado e toque no produto que você quer.` },
      action: {
        cards: products.map((p, i) => ({
          card_index: i,
          type: 'cta_url',
          header: { type: 'image', image: { link: imageUrl(env, p.image_path ?? '') } },
          body: { text: cardText(p) },
          action: { buttons: [{ type: 'quick_reply', quick_reply: { id: `quero_${p.slug}`.slice(0, 256), title: titles[i] } }] },
        })),
      },
    },
  }
}

/** Envia qualquer mensagem pronta (payload completo) pela Cloud API. Devolve o wamid. */
export async function sendPayload(token: string, phoneNumberId: string, payload: unknown): Promise<string> {
  const r = await fetch(`${GRAPH_FB}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await r.json() as { messages?: { id: string }[]; error?: { message?: string; error_data?: { details?: string } } }
  if (!r.ok || data.error || !data.messages?.[0]) {
    throw new HttpError(502, `WhatsApp: ${data.error?.error_data?.details ?? data.error?.message ?? r.status}`)
  }
  return data.messages[0].id
}
