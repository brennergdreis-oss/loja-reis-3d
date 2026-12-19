import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import type { Product } from '../lib/types'
import { money, waLink } from '../lib/format'
import { ProductImage } from '../components/ProductImage'
import { useStoreSettings } from '../lib/useStoreSettings'
import { cartMessage, MAX_QTY, useCart } from '../lib/cart'

export default function CartPage() {
  const s = useStoreSettings()
  const cart = useCart()
  const [removed, setRemoved] = useState<string[]>([])
  const [sent, setSent] = useState(false)

  useEffect(() => { document.title = `Carrinho | ${s.store_name}` }, [s])

  // Confere o carrinho com a loja: preço atual e produtos que saíram do catálogo.
  const ids = [...new Set(cart.items.map(i => i.product_id))].sort().join(',')
  useEffect(() => {
    if (!ids) return
    supabase.from('products').select('id,name,slug,price,image_path,published,option_values,option_images')
      .in('id', ids.split(',')).then(({ data, error }) => {
        if (error || !data) return
        const byId = new Map((data as Product[]).map(p => [p.id, p]))
        const gone: string[] = []
        cart.refresh(i => {
          const p = byId.get(i.product_id)
          if (!p || !p.published || (i.option && !(p.option_values ?? []).includes(i.option))) { gone.push(i.name); return null }
          const image = (i.option && p.option_images?.[i.option]) || p.image_path
          return { ...i, name: p.name, slug: p.slug, price: Number(p.price), image_path: image }
        })
        if (gone.length) setRemoved([...new Set(gone)])
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids])

  const msg = cartMessage(cart.items, cart.total, 'reis3d.com.br')

  if (cart.items.length === 0) {
    return (
      <div className="empty">
        {removed.length > 0 && <div className="alert error">Saiu da loja e foi tirado do carrinho: {removed.join(', ')}.</div>}
        <h1>Seu carrinho está vazio</h1>
        <p>Escolha os produtos no catálogo e clique em "Adicionar ao carrinho".</p>
        <Link to="/" className="btn btn-primary">Ver catálogo</Link>
      </div>
    )
  }

  return (
    <section className="cart-page">
      <Link to="/" className="back">← Continuar comprando</Link>
      <h1>Seu carrinho</h1>
      {removed.length > 0 && <div className="alert error">Saiu da loja e foi tirado do carrinho: {removed.join(', ')}.</div>}

      <ul className="cart-list">
        {cart.items.map(i => (
          <li key={i.key} className="card cart-item">
            <Link to={`/produto/${i.slug}`} className="cart-thumb"><ProductImage path={i.image_path} alt={i.name} /></Link>
            <div className="cart-info">
              <Link to={`/produto/${i.slug}`}><strong>{i.name}</strong></Link>
              {i.option && <span className="muted small">{i.option_label || 'Opção'}: {i.option}</span>}
              {i.note && <span className="muted small">{i.note_label || 'Observação'}: {i.note}</span>}
              <span className="muted small">{money(i.price)} cada</span>
            </div>
            <div className="cart-qty" aria-label={`Quantidade de ${i.name}`}>
              <button type="button" className="qty-btn" aria-label="Diminuir" disabled={i.qty <= 1} onClick={() => cart.setQty(i.key, i.qty - 1)}>−</button>
              <input type="number" inputMode="numeric" min={1} max={MAX_QTY} value={i.qty} aria-label="Quantidade"
                onChange={e => cart.setQty(i.key, Number(e.target.value))} />
              <button type="button" className="qty-btn" aria-label="Aumentar" disabled={i.qty >= MAX_QTY} onClick={() => cart.setQty(i.key, i.qty + 1)}>+</button>
            </div>
            <div className="cart-line-total">
              <strong>{money(i.qty * i.price)}</strong>
              <button type="button" className="link" onClick={() => cart.remove(i.key)}>Remover</button>
            </div>
          </li>
        ))}
      </ul>

      <div className="panel cart-summary">
        <div className="cart-total-row"><span>Total dos produtos</span><strong className="price big">{money(cart.total)}</strong></div>
        <p className="muted small">
          Ao finalizar, o pedido vai pronto para o nosso WhatsApp. Lá pedimos o seu CEP e o endereço de entrega
          e enviamos a chave PIX para o pagamento.
        </p>
        <a className="btn btn-whats btn-lg cart-finish" href={waLink(s.whatsapp, msg)} target="_blank" rel="noopener"
          onClick={() => setSent(true)}>Finalizar pedido pelo WhatsApp</a>
        {sent && (
          <div className="cart-sent">
            <p>Seu pedido foi aberto no WhatsApp. É só enviar a mensagem por lá.</p>
            <button type="button" className="btn btn-outline" onClick={() => { cart.clear(); setSent(false) }}>Já enviei, esvaziar o carrinho</button>
          </div>
        )}
      </div>
    </section>
  )
}
