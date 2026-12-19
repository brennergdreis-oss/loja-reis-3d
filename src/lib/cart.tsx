import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { money } from './format'

/** Um item do carrinho da loja. A mesma peça com outra escolha/observação vira outra linha. */
export interface CartItem {
  key: string
  product_id: string; slug: string; name: string; price: number; image_path: string | null
  option_label: string | null; option: string | null
  note_label: string | null; note: string | null
  qty: number
}
type NewItem = Omit<CartItem, 'key' | 'qty'>

const STORAGE = 'reis3d-carrinho'
export const MAX_QTY = 99

function load(): CartItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE) ?? '[]')
    return Array.isArray(raw) ? raw.filter(i => i && typeof i.product_id === 'string' && Number(i.qty) > 0) : []
  } catch { return [] }
}

const itemKey = (i: NewItem) => [i.product_id, i.option ?? '', (i.note ?? '').trim()].join('|')

interface CartApi {
  items: CartItem[]
  count: number
  total: number
  add(item: NewItem, qty?: number): void
  setQty(key: string, qty: number): void
  remove(key: string): void
  clear(): void
  /** Atualiza nome/preço/foto pelos dados atuais da loja e tira o que saiu do catálogo. */
  refresh(update: (i: CartItem) => CartItem | null): void
}

const CartContext = createContext<CartApi | null>(null)

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>(load)

  useEffect(() => { try { localStorage.setItem(STORAGE, JSON.stringify(items)) } catch { /* sem espaço/modo privado */ } }, [items])
  // Carrinho aberto em outra aba
  useEffect(() => {
    const on = (e: StorageEvent) => { if (e.key === STORAGE) setItems(load()) }
    window.addEventListener('storage', on)
    return () => window.removeEventListener('storage', on)
  }, [])

  const add = useCallback((item: NewItem, qty = 1) => {
    const clean = { ...item, note: item.note?.trim() || null }
    const key = itemKey(clean)
    setItems(cur => {
      const found = cur.find(i => i.key === key)
      if (found) return cur.map(i => i.key === key ? { ...i, ...clean, qty: Math.min(MAX_QTY, i.qty + qty) } : i)
      return [...cur, { ...clean, key, qty: Math.min(MAX_QTY, qty) }]
    })
  }, [])
  const setQty = useCallback((key: string, qty: number) => {
    setItems(cur => cur.map(i => i.key === key ? { ...i, qty: Math.max(1, Math.min(MAX_QTY, Math.floor(qty) || 1)) } : i))
  }, [])
  const remove = useCallback((key: string) => setItems(cur => cur.filter(i => i.key !== key)), [])
  const clear = useCallback(() => setItems([]), [])
  const refresh = useCallback((update: (i: CartItem) => CartItem | null) => {
    setItems(cur => cur.map(update).filter((i): i is CartItem => !!i))
  }, [])

  const api = useMemo<CartApi>(() => ({
    items, add, setQty, remove, clear, refresh,
    count: items.reduce((s, i) => s + i.qty, 0),
    total: Math.round(items.reduce((s, i) => s + i.qty * i.price, 0) * 100) / 100,
  }), [items, add, setQty, remove, clear, refresh])

  return <CartContext.Provider value={api}>{children}</CartContext.Provider>
}

export function useCart(): CartApi {
  const c = useContext(CartContext)
  if (!c) throw new Error('useCart fora do CartProvider')
  return c
}

/** Frase que o atendente do WhatsApp usa para reconhecer um pedido vindo do carrinho. */
export const CART_MARKER = 'Pedido feito no carrinho do site'

/** Opção de entrega cotada no carrinho (Melhor Envio) ou retirada. */
export interface ShipOption { id: string; name: string; company: string; price: number; days: number | null }
export interface ChosenShipping extends ShipOption { cep: string }

export const fmtCep = (cep: string) => cep.replace(/^(\d{5})(\d{3})$/, '$1-$2')
export const shipLabel = (o: ShipOption) => o.id === 'retirada' ? o.name : [o.company, o.name].filter(Boolean).join(' ')
export const shipDays = (d: number | null) => d == null ? '' : `${d} ${d === 1 ? 'dia útil' : 'dias úteis'}`

/** Mensagem que vai pronta para o WhatsApp da loja ao finalizar o carrinho. */
export function cartMessage(items: CartItem[], total: number, site: string, ship?: ChosenShipping | null): string {
  const lines = items.map((i, n) => {
    const extra = [
      i.option ? `   ${i.option_label || 'Opção'}: ${i.option}` : '',
      i.note ? `   ${i.note_label || 'Observação'}: ${i.note}` : '',
    ].filter(Boolean).join('\n')
    return `${n + 1}. ${i.qty}x ${i.name} (${money(i.price)} cada) = ${money(i.qty * i.price)}${extra ? `\n${extra}` : ''}`
  })
  let tail = `*Total dos produtos: ${money(total)}*`
  if (ship) {
    tail += ship.id === 'retirada'
      ? `\nEntrega: ${ship.name}`
      : `\nFrete: ${shipLabel(ship)}, ${money(ship.price)}${ship.days != null ? ` (até ${shipDays(ship.days)}, já com a produção)` : ''} para o CEP ${fmtCep(ship.cep)}`
    tail += `\n*Total com entrega: ${money(Math.round((total + ship.price) * 100) / 100)}*`
  }
  return `Olá! Quero finalizar meu pedido:\n\n${lines.join('\n')}\n\n${tail}\n\n${CART_MARKER} ${site}`
}
