import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import type { Product } from '../lib/types'
import { money, waLink } from '../lib/format'
import { ProductImage } from '../components/ProductImage'
import { useStoreSettings } from '../lib/useStoreSettings'
import { cartMessage, freeShippingHint, MAX_QTY, useCart } from '../lib/cart'
import { useShipping } from '../lib/useShipping'
import { ShipOptions } from './ShipOptions'

export default function CartPage() {
  const s = useStoreSettings()
  const cart = useCart()
  const [removed, setRemoved] = useState<string[]>([])
  const [rechoose, setRechoose] = useState<string[]>([])
  const [sent, setSent] = useState(false)
  const frete = useShipping(cart.items)
  const { freteOn, freeRules, cep, setCep, quote, validQuote, ship, quoting, quoteError, calcFrete } = frete
  // Finalizar a compra no site (Mercado Pago / PIX): só aparece quando está ligado no Gestor
  const [checkoutOn, setCheckoutOn] = useState(false)
  useEffect(() => {
    supabase.rpc('loja_checkout_status').then(({ data }) => setCheckoutOn(!!(data as { enabled?: boolean } | null)?.enabled))
  }, [])

  useEffect(() => { document.title = `Carrinho | ${s.store_name}` }, [s])

  // Confere o carrinho com a loja: preço atual e produtos que saíram do catálogo.
  const ids = [...new Set(cart.items.map(i => i.product_id))].sort().join(',')
  useEffect(() => {
    if (!ids) return
    supabase.from('products').select('id,name,slug,price,image_path,published,option_values,option_images,option2_values')
      .in('id', ids.split(',')).then(({ data, error }) => {
        if (error || !data) return
        const byId = new Map((data as Product[]).map(p => [p.id, p]))
        const gone: string[] = [], changed: string[] = []
        cart.refresh(i => {
          const p = byId.get(i.product_id)
          // a escolha precisa existir hoje no produto (e item antigo, de antes da escolha virar obrigatória, sai)
          const valid = (values: string[] | null | undefined, v?: string | null) => values?.length ? !!v && values.includes(v) : !v
          if (!p || !p.published) { gone.push(i.name); return null }
          if (!valid(p.option_values, i.option) || !valid(p.option2_values, i.option2)) { changed.push(i.name); return null }
          const image = (i.option && p.option_images?.[i.option]) || p.image_path
          return { ...i, name: p.name, slug: p.slug, price: Number(p.price), image_path: image }
        })
        if (gone.length) setRemoved([...new Set(gone)])
        if (changed.length) setRechoose([...new Set(changed)])
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids])

  const grand = Math.round((cart.total + (ship?.price ?? 0)) * 100) / 100
  const savedCep = cep.replace(/\D/g, '')
  const hint = freeRules ? freeShippingHint(freeRules, cart.total, validQuote?.cep ?? (savedCep.length === 8 ? savedCep : null)) : null

  const msg = cartMessage(cart.items, cart.total, 'reis3d.com.br', ship)

  if (cart.items.length === 0) {
    return (
      <div className="empty">
        {removed.length > 0 && <div className="alert error">Saiu da loja e foi tirado do carrinho: {removed.join(', ')}.</div>}
        {rechoose.length > 0 && <div className="alert error">As opções mudaram. Abra o produto e escolha de novo: {rechoose.join(', ')}.</div>}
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
        {rechoose.length > 0 && <div className="alert error">As opções mudaram. Abra o produto e escolha de novo: {rechoose.join(', ')}.</div>}

      <ul className="cart-list">
        {cart.items.map(i => (
          <li key={i.key} className="card cart-item">
            <Link to={`/produto/${i.slug}`} className="cart-thumb"><ProductImage path={i.image_path} alt={i.name} /></Link>
            <div className="cart-info">
              <Link to={`/produto/${i.slug}`}><strong>{i.name}</strong></Link>
              {i.option && <span className="muted small">{i.option_label || 'Opção'}: {i.option}</span>}
              {i.option2 && <span className="muted small">{i.option2_label || 'Opção'}: {i.option2}</span>}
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
        <div className="cart-total-row"><span>Total dos produtos</span><strong className={ship ? '' : 'price big'}>{money(cart.total)}</strong></div>
        {freteOn && (
          <div className="cart-ship">
            {hint && <p className="free-hint">🚚 {hint}</p>}
            <form className="cart-cep" onSubmit={calcFrete}>
              <label>Calcular frete
                <input inputMode="numeric" autoComplete="postal-code" placeholder="CEP" maxLength={9} value={cep}
                  onChange={e => setCep(e.target.value)} />
              </label>
              <button className="btn btn-outline" disabled={quoting}>{quoting ? 'Calculando...' : 'Calcular'}</button>
            </form>
            <a className="small" href="https://buscacepinter.correios.com.br/app/endereco/index.php" target="_blank" rel="noopener">Não sei meu CEP</a>
            {quoteError && <p className="alert error small">{quoteError}</p>}
            {quote && !validQuote && <p className="muted small">O carrinho mudou. Calcule o frete de novo.</p>}
            <ShipOptions s={frete} />
          </div>
        )}
        {ship && <div className="cart-total-row"><span>Total com entrega</span><strong className="price big">{money(grand)}</strong></div>}
        {checkoutOn ? (<>
          <Link to="/finalizar" className="btn btn-primary btn-lg cart-finish">Finalizar compra</Link>
          <p className="muted small">Você informa o endereço, escolhe a entrega e paga por PIX ou cartão aqui mesmo no site.</p>
          <p className="small">Prefere falar com a gente? <a href={waLink(s.whatsapp, msg)} target="_blank" rel="noopener" onClick={() => setSent(true)}>Fechar o pedido pelo WhatsApp</a></p>
        </>) : (<>
          <p className="muted small">
            {ship
              ? 'Ao finalizar, o pedido vai pronto para o nosso WhatsApp, com a entrega escolhida. Lá pedimos o endereço completo e enviamos a chave PIX para o pagamento.'
              : 'Ao finalizar, o pedido vai pronto para o nosso WhatsApp. Lá pedimos o seu CEP e o endereço de entrega e enviamos a chave PIX para o pagamento.'}
          </p>
          <a className="btn btn-whats btn-lg cart-finish" href={waLink(s.whatsapp, msg)} target="_blank" rel="noopener"
            onClick={() => setSent(true)}>Finalizar pedido pelo WhatsApp</a>
        </>)}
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
