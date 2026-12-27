import { supabase } from './supabase'
import type { OrderStatus, Product } from './types'

export type MugProduct = Pick<Product, 'id' | 'name' | 'image_path' | 'option_label' | 'option_values' | 'option_images' | 'note_label'>
export interface MugItem {
  id: string; product_id: string | null; name: string; description: string | null; quantity: number; unit_price: number
  orders: { id: string; number: number; status: OrderStatus; created_at: string; payments: { amount: number }[] }
}
export interface RankRow { club: string; image: string | null; qty: number; revenue: number; pending: number }
export interface Ranking {
  rows: RankRow[]; sold: number; revenue: number; pending: number; soldOrders: number
  /** itens de caneca sem um clube conhecido na descrição */
  unknown: MugItem[]
}

const PAGE = 1000
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

export async function loadMugs(): Promise<{ products: MugProduct[]; items: MugItem[] }> {
  const p = await supabase.from('products').select('id, name, image_path, option_label, option_values, option_images, note_label').ilike('name', '%caneca%').order('name')
  if (p.error) throw p.error
  const products = p.data as MugProduct[]
  // pelo produto (mesmo que o item tenha outro título) ou pelo nome (item avulso, produto excluído)
  const filter = ['name.ilike.*caneca*', ...(products.length ? [`product_id.in.(${products.map(x => x.id).join(',')})`] : [])].join(',')
  const items: MugItem[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('order_items')
      .select('id, product_id, name, description, quantity, unit_price, orders!inner(id, number, status, created_at, payments(amount))')
      .or(filter).order('id').range(from, from + PAGE - 1)
    if (error) throw error
    items.push(...(data as unknown as MugItem[]))
    if (data.length < PAGE) break
  }
  return { products, items }
}

/** Venda confirmada: o pedido já recebeu algum pagamento ou já saiu de "Aguardando" (entrou em produção). */
export const isConfirmed = (i: MugItem) => i.orders.status !== 'aguardando' || i.orders.payments.some(p => Number(p.amount) > 0)

/** Clube do item: "Clube: X" na descrição; sem isso, o nome do clube no título ou na descrição, fora do nome de personalização. */
export function clubOf(item: MugItem, products: MugProduct[]): string | null {
  const own = products.find(p => p.id === item.product_id)
  for (const p of own ? [own] : products) {
    const clubs = [...(p.option_values ?? [])].sort((a, b) => b.length - a.length)
    const segments = (item.description ?? '').split(/ · |\n/)
    const label = norm(p.option_label || 'Clube')
    const chosen = segments.find(s => s.includes(':') && norm(s.slice(0, s.indexOf(':'))) === label)
    if (chosen) {
      const value = norm(chosen.slice(chosen.indexOf(':') + 1))
      const hit = clubs.find(c => norm(c) === value)
      if (hit) return hit
    }
    const note = norm(p.note_label ?? '')
    const free = segments.filter(s => { const n = norm(s); return !/^(nome|observacao)\b/.test(n) && !(note && n.startsWith(note)) })
    const text = ` ${norm([item.name, ...free].join(' '))} `
    const found = clubs.filter(c => text.includes(` ${norm(c)} `))
    if (found.length === 1) return found[0]
  }
  return null
}

/** Ranking do período. `start` e `end` são datas locais AAAA-MM-DD, inclusive; vazio = sem limite. */
export function rankMugs(products: MugProduct[], items: MugItem[], start = '', end = ''): Ranking {
  const rows = new Map<string, RankRow>()
  for (const p of products) for (const c of p.option_values ?? []) {
    if (!rows.has(c)) rows.set(c, { club: c, image: p.option_images?.[c] ?? null, qty: 0, revenue: 0, pending: 0 })
  }
  const r: Ranking = { rows: [], sold: 0, revenue: 0, pending: 0, soldOrders: 0, unknown: [] }
  const orders = new Set<string>()
  for (const i of items) {
    const day = new Date(i.orders.created_at).toLocaleDateString('sv-SE') // AAAA-MM-DD no horário local
    if ((start && day < start) || (end && day > end)) continue
    const qty = Number(i.quantity), confirmed = isConfirmed(i)
    const club = clubOf(i, products)
    const row = club ? rows.get(club) : undefined
    if (!row) r.unknown.push(i)
    if (confirmed) {
      const value = qty * Number(i.unit_price)
      r.sold += qty; r.revenue += value; orders.add(i.orders.id)
      if (row) { row.qty += qty; row.revenue += value }
    } else {
      r.pending += qty
      if (row) row.pending += qty
    }
  }
  r.soldOrders = orders.size
  r.rows = [...rows.values()].sort((a, b) => b.qty - a.qty || b.pending - a.pending || a.club.localeCompare(b.club, 'pt-BR'))
  return r
}
