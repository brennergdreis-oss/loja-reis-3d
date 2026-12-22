// Produtos em carrossel no WhatsApp (mensagem interativa "carousel" da Cloud API):
// cartões com foto, nome, preço e botão "Comprar no site" que o cliente passa para o lado.
// Limites da Meta: 2 a 10 cartões por mensagem, texto do cartão até 160 caracteres,
// botão até 20 caracteres, todos os cartões com o mesmo tipo de botão.
import { GRAPH_FB, HttpError, SUPA_KEY, SUPA_URL, type Env } from './supa'

const SITE = 'https://reis3d.com.br'
const MAX_CARDS = 10

export interface CarouselProduct {
  name: string; slug: string; price: number; available: boolean; image_path: string | null
  category: { name: string; sort_order: number | null } | null
}
export interface CarouselGroup { title: string; categories: string[]; products: CarouselProduct[] }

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

/**
 * Separa os produtos em carrosséis de até 10 cartões, um por categoria.
 * Categoria grande vira partes do mesmo tamanho; categoria com 1 produto junta com a vizinha
 * (o carrossel precisa de pelo menos 2 cartões).
 */
export function groupCarousels(products: CarouselProduct[], filtro = 'todos'): CarouselGroup[] {
  const f = norm(filtro)
  const byCat = new Map<string, CarouselProduct[]>()
  for (const p of products) {
    const cat = p.category?.name ?? 'Outros'
    if (f && f !== 'todos' && norm(cat) !== f) continue
    byCat.set(cat, [...(byCat.get(cat) ?? []), p])
  }
  const groups: CarouselGroup[] = []
  for (const [cat, items] of byCat) {
    const parts = Math.ceil(items.length / MAX_CARDS)
    const size = Math.ceil(items.length / parts)
    for (let i = 0; i < items.length; i += size) {
      groups.push({ title: cat, categories: [cat], products: items.slice(i, i + size) })
    }
  }
  // junta grupos de 1 cartão com o vizinho que tiver espaço
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].products.length >= 2) continue
    // vizinho com menos cartões, para não deixar um carrossel cheio demais
    const j = [i - 1, i + 1]
      .filter(k => groups[k] && groups[k].products.length + groups[i].products.length <= MAX_CARDS)
      .sort((x, y) => groups[x].products.length - groups[y].products.length)[0]
    if (j === undefined) continue
    const [a, b] = j > i ? [groups[i], groups[j]] : [groups[j], groups[i]]
    const merged = { title: `${a.title} e ${b.title}`, categories: [...a.categories, ...b.categories], products: [...a.products, ...b.products] }
    groups.splice(Math.min(i, j), 2, merged)
    i = -1
  }
  const total = new Map<string, number>()
  for (const g of groups) total.set(g.title, (total.get(g.title) ?? 0) + 1)
  const seen = new Map<string, number>()
  return groups.filter(g => g.products.length >= 2).map(g => {
    const n = total.get(g.title) ?? 1
    if (n === 1) return g
    const k = (seen.get(g.title) ?? 0) + 1
    seen.set(g.title, k)
    return { ...g, title: `${g.title} (${k}/${n})` }
  })
}

export function imageUrl(env: Env, path: string): string {
  return `${env.SUPABASE_URL || SUPA_URL}/storage/v1/object/public/product-images/${path.split('/').map(encodeURIComponent).join('/')}`
}

/** Corpo da mensagem interativa de carrossel (exportado para teste). */
export function carouselPayload(env: Env, to: string, group: CarouselGroup) {
  return {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive',
    interactive: {
      type: 'carousel',
      body: { text: `*${group.title}*\nPasse para o lado e toque em "Comprar no site" para fazer o pedido.` },
      action: {
        cards: group.products.map((p, i) => ({
          card_index: i,
          type: 'cta_url',
          header: { type: 'image', image: { link: imageUrl(env, p.image_path ?? '') } },
          body: { text: `*${p.name}*`.slice(0, 120) + `\n${brl(Number(p.price))} · ${p.available ? 'Pronta entrega' : 'Sob encomenda'}` },
          action: { name: 'cta_url', parameters: { display_text: 'Comprar no site', url: `${SITE}/produto/${p.slug}` } },
        })),
      },
    },
  }
}

export async function sendCarousel(env: Env, token: string, phoneNumberId: string, to: string, group: CarouselGroup): Promise<string> {
  const r = await fetch(`${GRAPH_FB}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(carouselPayload(env, to, group)),
  })
  const data = await r.json() as { messages?: { id: string }[]; error?: { message?: string; error_data?: { details?: string } } }
  if (!r.ok || data.error || !data.messages?.[0]) {
    throw new HttpError(502, `WhatsApp: ${data.error?.error_data?.details ?? data.error?.message ?? r.status}`)
  }
  return data.messages[0].id
}
