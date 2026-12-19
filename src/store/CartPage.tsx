import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import type { Product } from '../lib/types'
import { money, waLink } from '../lib/format'
import { ProductImage } from '../components/ProductImage'
import { useStoreSettings } from '../lib/useStoreSettings'
import { cartMessage, fmtCep, freeShippingHint, MAX_QTY, shipDays, shipLabel, useCart, type FreeRules, type ShipOption } from '../lib/cart'

const CEP_KEY = 'reis3d-cep'
interface Quote { sig: string; cep: string; options: ShipOption[]; note: string | null }

export default function CartPage() {
  const s = useStoreSettings()
  const cart = useCart()
  const [removed, setRemoved] = useState<string[]>([])
  const [sent, setSent] = useState(false)
  // Frete (Melhor Envio): só aparece quando está ligado no Gestor
  const [freteOn, setFreteOn] = useState(false)
  const [freeRules, setFreeRules] = useState<FreeRules | null>(null)
  const [cep, setCep] = useState(() => { try { return localStorage.getItem(CEP_KEY) ?? '' } catch { return '' } })
  const [quote, setQuote] = useState<Quote | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [quoting, setQuoting] = useState(false)
  const [quoteError, setQuoteError] = useState<string | null>(null)

  useEffect(() => {
    supabase.rpc('frete_status').then(({ data }) => {
      const d = data as (FreeRules & { enabled?: boolean }) | null
      setFreteOn(!!d?.enabled)
      if (d?.enabled) setFreeRules({ free_min: d.free_min, free_states: d.free_states ?? [], local_free_min: d.local_free_min, local_cep_from: d.local_cep_from, local_cep_to: d.local_cep_to })
    })
  }, [])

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

  // A cotação vale para estes produtos e quantidades; mudou o carrinho, calcula de novo.
  const qtyById = new Map<string, number>()
  for (const i of cart.items) qtyById.set(i.product_id, (qtyById.get(i.product_id) ?? 0) + i.qty)
  const sig = [...qtyById].sort().map(([id, q]) => `${id}:${q}`).join(',')
  const validQuote = quote && quote.sig === sig ? quote : null
  const option = validQuote?.options.find(o => o.id === chosen) ?? null
  const ship = option && validQuote ? { ...option, cep: validQuote.cep } : null
  const grand = Math.round((cart.total + (ship?.price ?? 0)) * 100) / 100

  async function calcFrete(e?: FormEvent) {
    e?.preventDefault()
    const digits = cep.replace(/\D/g, '')
    if (digits.length !== 8) { setQuoteError('Digite os 8 números do CEP.'); return }
    setQuoting(true); setQuoteError(null)
    try { localStorage.setItem(CEP_KEY, digits) } catch { /* modo privado */ }
    const items = [...qtyById].map(([product_id, qty]) => ({ product_id, qty }))
    const { data, error } = await supabase.rpc('frete_cotar', { p_cep: digits, p_items: items })
    setQuoting(false)
    const r = data as { ok: boolean; cep?: string; options?: ShipOption[]; error?: string } | null
    if (error || !r) { setQuote(null); setQuoteError('Não consegui calcular o frete agora. Tente de novo ou combine pelo WhatsApp.'); return }
    if (!r.ok || !r.options?.length) { setQuote(null); setQuoteError(r.error ?? 'Não encontrei opções de entrega para esse CEP.'); return }
    const options = r.options.map(o => ({ ...o, price: Number(o.price) }))
    setQuote({ sig, cep: r.cep ?? digits, options, note: r.error ?? null })
    setChosen(options[0].id) // a mais barata já vem marcada
  }

  const savedCep = cep.replace(/\D/g, '')
  const hint = freeRules ? freeShippingHint(freeRules, cart.total, validQuote?.cep ?? (savedCep.length === 8 ? savedCep : null)) : null

  const msg = cartMessage(cart.items, cart.total, 'reis3d.com.br', ship)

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
        <div className="cart-total-row"><span>Total dos produtos</span><strong className={ship ? '' : 'price big'}>{money(cart.total)}</strong></div>
        {freteOn && (
          <div className="cart-ship">
            {hint && <p className="free-hint">🚚 {hint}</p>}
            <form className="cart-cep" onSubmit={calcFrete}>
              <label>Calcular frete
                <input inputMode="numeric" autoComplete="postal-code" placeholder="CEP" maxLength={9} value={cep}
                  onChange={e => { setCep(e.target.value.replace(/[^\d-]/g, '')); setQuoteError(null) }} />
              </label>
              <button className="btn btn-outline" disabled={quoting}>{quoting ? 'Calculando...' : 'Calcular'}</button>
            </form>
            <a className="small" href="https://buscacepinter.correios.com.br/app/endereco/index.php" target="_blank" rel="noopener">Não sei meu CEP</a>
            {quoteError && <p className="alert error small">{quoteError}</p>}
            {quote && !validQuote && <p className="muted small">O carrinho mudou. Calcule o frete de novo.</p>}
            {validQuote && (
              <fieldset className="ship-options">
                <legend className="muted small">Entrega para o CEP {fmtCep(validQuote.cep)}</legend>
                {validQuote.note && <p className="muted small">{validQuote.note}</p>}
                {validQuote.options.map((o, n) => (
                  <label key={o.id} className={`ship-option${chosen === o.id ? ' on' : ''}`}>
                    <input type="radio" name="frete" checked={chosen === o.id} onChange={() => setChosen(o.id)} />
                    <span className="ship-name">{shipLabel(o)}
                      {o.free ? <span className="tag tag-green">Frete grátis</span>
                        : n === 0 && o.id !== 'retirada' && <span className="tag tag-green">Mais barato</span>}
                      {o.days != null && <span className="muted small">Chega em até {shipDays(o.days)} (já com a produção)</span>}
                    </span>
                    <strong>{o.price > 0 ? money(o.price) : 'Grátis'}</strong>
                  </label>
                ))}
              </fieldset>
            )}
          </div>
        )}
        {ship && <div className="cart-total-row"><span>Total com entrega</span><strong className="price big">{money(grand)}</strong></div>}
        <p className="muted small">
          {ship
            ? 'Ao finalizar, o pedido vai pronto para o nosso WhatsApp, com a entrega escolhida. Lá pedimos o endereço completo e enviamos a chave PIX para o pagamento.'
            : 'Ao finalizar, o pedido vai pronto para o nosso WhatsApp. Lá pedimos o seu CEP e o endereço de entrega e enviamos a chave PIX para o pagamento.'}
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
