import type { Product } from '../lib/types'
import { money, parseNumber } from '../lib/format'

export interface ItemDraft { product_id: string; name: string; description: string; quantity: string; unit_price: string }
export const emptyItem = (): ItemDraft => ({ product_id: '', name: '', description: '', quantity: '1', unit_price: '' })
export const itemSubtotal = (i: ItemDraft) => {
  const q = parseNumber(i.quantity), p = parseNumber(i.unit_price)
  return Number.isFinite(q) && Number.isFinite(p) ? Math.round(q * p * 100) / 100 : 0
}

const SEP = ' · '
/** Troca uma escolha na descrição ("Cor do kimono: Azul · Cor da faixa: Roxa · resto"), sem mexer no resto. */
function withChoice(description: string, labels: string[], label: string, value: string) {
  const parts = description.split(SEP).filter(Boolean)
  const of = (l: string) => parts.find(x => x.startsWith(`${l}: `))
  const chosen = labels.map(l => l === label ? (value ? `${l}: ${value}` : undefined) : of(l))
  return [...chosen, ...parts.filter(x => !labels.some(l => x.startsWith(`${l}: `)))].filter(Boolean).join(SEP)
}

/** Editor de itens (produtos do catálogo ou itens avulsos) usado em pedidos e orçamentos. */
export function ItemsEditor({ items, products, onChange }: { items: ItemDraft[]; products: Product[]; onChange: (i: ItemDraft[]) => void }) {
  const set = (idx: number, patch: Partial<ItemDraft>) => onChange(items.map((it, i) => i === idx ? { ...it, ...patch } : it))
  return (
    <div className="items">
      {items.map((it, idx) => (
        <div key={idx} className="item-row">
          <label className="item-product">Produto
            <select value={it.product_id} onChange={e => {
              const p = products.find(x => x.id === e.target.value)
              set(idx, p ? { product_id: p.id, name: p.name, description: p.option_values?.length ? '' : (p.description ?? ''), unit_price: String(p.price).replace('.', ',') } : { product_id: '' })
            }}>
              <option value="">Item avulso / personalizado</option>
              {products.map(p => <option key={p.id} value={p.id}>{p.name} ({money(p.price)})</option>)}
            </select>
          </label>
          <label className="item-name">Nome do item *<input required value={it.name} onChange={e => set(idx, { name: e.target.value })} /></label>
          {(() => {
            const p = products.find(x => x.id === it.product_id)
            if (!p) return null
            const picks = [{ label: p.option_label || 'Opção', values: p.option_values ?? [] }, { label: p.option2_label || 'Opção', values: p.option2_values ?? [] }].filter(c => c.values.length)
            return picks.map(c => (
              <label key={c.label} className="item-desc">{c.label}
                <select value={c.values.find(v => it.description.split(SEP).includes(`${c.label}: ${v}`)) ?? ''}
                  onChange={e => set(idx, { description: withChoice(it.description, picks.map(x => x.label), c.label, e.target.value) })}>
                  <option value="">Escolha...</option>
                  {c.values.map(o => <option key={o} value={o}>{o}</option>)}
                </select></label>))
          })()}
          <label className="item-desc">Descrição<input value={it.description} onChange={e => set(idx, { description: e.target.value })} /></label>
          <label className="item-qty">Qtd.<input required inputMode="decimal" value={it.quantity} onChange={e => set(idx, { quantity: e.target.value })} /></label>
          <label className="item-price">Valor unit. (R$)<input required inputMode="decimal" value={it.unit_price} onChange={e => set(idx, { unit_price: e.target.value })} placeholder="0,00" /></label>
          <div className="item-sub"><span className="muted small">Subtotal</span><strong>{money(itemSubtotal(it))}</strong></div>
          <button type="button" className="icon-btn remove" aria-label="Remover item" disabled={items.length === 1}
            onClick={() => onChange(items.filter((_, i) => i !== idx))}>✕</button>
        </div>
      ))}
      <button type="button" className="btn btn-outline" onClick={() => onChange([...items, emptyItem()])}>+ Adicionar item</button>
    </div>
  )
}

export function itemsToPayload(items: ItemDraft[]): { ok: true; items: object[] } | { ok: false; error: string } {
  const out = []
  for (const [n, i] of items.entries()) {
    const q = parseNumber(i.quantity), p = parseNumber(i.unit_price)
    if (!i.name.trim()) return { ok: false, error: `Informe o nome do item ${n + 1}.` }
    if (!(q > 0)) return { ok: false, error: `Quantidade inválida no item ${n + 1}.` }
    if (!(p >= 0)) return { ok: false, error: `Valor inválido no item ${n + 1}.` }
    out.push({ product_id: i.product_id || null, name: i.name.trim(), description: i.description.trim() || null, quantity: q, unit_price: Math.round(p * 100) / 100 })
  }
  return { ok: true, items: out }
}
