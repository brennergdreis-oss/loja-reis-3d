import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { money } from '../lib/format'
import { useStoreSettings } from '../lib/useStoreSettings'
import { shipPriceLabel, useCart } from '../lib/cart'
import { expectPurchase, trackCheckout } from '../lib/metaPixel'
import { useShipping } from '../lib/useShipping'
import { ShipOptions } from './ShipOptions'

interface Status { enabled: boolean; mercadopago: boolean; pix: boolean; frete: boolean }
type Pay = 'mercadopago' | 'pix'
const FIELDS = ['nome', 'whatsapp', 'rua', 'numero', 'complemento', 'bairro', 'cidade', 'uf'] as const
type Form = Record<typeof FIELDS[number], string>
const EMPTY: Form = { nome: '', whatsapp: '', rua: '', numero: '', complemento: '', bairro: '', cidade: '', uf: '' }

const fmtPhone = (v: string) => {
  const d = v.replace(/\D/g, '').slice(0, 11)
  if (d.length <= 2) return d
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`
  return `(${d.slice(0, 2)}) ${d.slice(2, d.length - 4)}-${d.slice(-4)}`
}

/** Finalização da compra no site: dados, endereço, entrega e pagamento (Mercado Pago ou PIX). */
export default function CheckoutPage() {
  const s = useStoreSettings()
  const cart = useCart()
  const nav = useNavigate()
  const [st, setSt] = useState<Status | null>(null)
  const [f, setF] = useState<Form>(EMPTY)
  const [pay, setPay] = useState<Pay | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const frete = useShipping(cart.items, { autoQuote: true })
  const { cep, setCep, calcFrete, quoting, quoteError, validQuote, ship } = frete
  const filledCep = useRef('')
  const tracked = useRef(false)

  useEffect(() => { document.title = `Finalizar compra | ${s.store_name}` }, [s])
  useEffect(() => {
    supabase.rpc('loja_checkout_status').then(({ data }) => {
      const d = data as Status | null
      setSt(d ?? { enabled: false, mercadopago: false, pix: false, frete: false })
      if (d) setPay(d.mercadopago ? 'mercadopago' : d.pix ? 'pix' : null)
    })
  }, [])

  useEffect(() => {
    if (!st?.enabled || tracked.current || cart.items.length === 0) return
    tracked.current = true
    trackCheckout(cart.items)
  }, [st, cart.items])

  // Preenche rua, bairro e cidade pelo CEP (ViaCEP). Se falhar, o cliente digita.
  useEffect(() => {
    const d = validQuote?.cep ?? ''
    if (d.length !== 8 || filledCep.current === d) return
    filledCep.current = d
    fetch(`https://viacep.com.br/ws/${d}/json/`).then(r => r.json()).then((v: { erro?: boolean; logradouro?: string; bairro?: string; localidade?: string; uf?: string }) => {
      if (v.erro) return
      setF(cur => ({ ...cur, rua: v.logradouro || cur.rua, bairro: v.bairro || cur.bairro, cidade: v.localidade || cur.cidade, uf: v.uf || cur.uf }))
    }).catch(() => { /* sem preenchimento automático */ })
  }, [validQuote?.cep])

  if (cart.items.length === 0) {
    return (
      <div className="empty">
        <h1>Seu carrinho está vazio</h1>
        <Link to="/" className="btn btn-primary">Ver catálogo</Link>
      </div>
    )
  }
  if (!st) return <p className="muted">Carregando...</p>
  if (!st.enabled) {
    return (
      <div className="empty">
        <h1>Finalização pelo site indisponível</h1>
        <p>Volte ao carrinho e finalize o pedido pelo WhatsApp.</p>
        <Link to="/carrinho" className="btn btn-primary">Voltar ao carrinho</Link>
      </div>
    )
  }

  const pickup = ship?.id === 'retirada'
  const needsAddress = !pickup
  const shipPrice = ship?.price ?? 0
  const grand = Math.round((cart.total + shipPrice) * 100) / 100
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: k === 'whatsapp' ? fmtPhone(e.target.value) : e.target.value })

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!pay) return setError('Escolha a forma de pagamento.')
    if (st!.frete && !ship) return setError('Calcule o frete com o seu CEP e escolha a entrega.')
    setBusy(true)
    const { data, error: err } = await supabase.rpc('loja_checkout', { p: {
      ...f,
      cep: ship?.cep ?? cep,
      entrega: st!.frete ? ship!.id : 'a_combinar',
      pagamento: pay,
      itens: cart.items.map(i => ({ product_id: i.product_id, qty: i.qty, option: i.option, option2: i.option2 ?? null, note: i.note })),
    } })
    const r = data as { ok: boolean; error?: string; token?: string; link?: string | null; frete_mudou?: boolean } | null
    if (err || !r) { setBusy(false); return setError('Não consegui registrar o pedido agora. Tente de novo em instantes.') }
    if (!r.ok) {
      setBusy(false)
      if (r.frete_mudou) calcFrete()
      return setError(r.error ?? 'Confira os dados.')
    }
    if (r.token) expectPurchase(r.token, cart.items)
    cart.clear()
    // Vai para a página do pedido (não direto ao Mercado Pago): o pagamento abre em outra aba e
    // esta página mostra a confirmação sozinha quando o cliente volta.
    nav(`/pedido/${r.token}`, { replace: true })
  }

  return (
    <section className="cart-page checkout">
      <Link to="/carrinho" className="back">← Voltar ao carrinho</Link>
      <h1>Finalizar compra</h1>
      <form onSubmit={submit} className="checkout-grid">
        <div>
          <fieldset className="panel">
            <legend>Seus dados</legend>
            <div className="form-grid">
              <label>Nome completo<input required autoComplete="name" value={f.nome} onChange={set('nome')} /></label>
              <label>WhatsApp com DDD<input required inputMode="tel" autoComplete="tel-national" placeholder="(31) 99999-9999" value={f.whatsapp} onChange={set('whatsapp')} /></label>
            </div>
          </fieldset>

          <fieldset className="panel">
            <legend>Entrega</legend>
            {st.frete ? (<>
              <div className="cart-cep">
                <label>CEP
                  <input inputMode="numeric" autoComplete="postal-code" placeholder="00000-000" maxLength={9} value={cep}
                    onChange={e => setCep(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); calcFrete() } }} />
                </label>
                <button type="button" className="btn btn-outline" disabled={quoting} onClick={() => calcFrete()}>{quoting ? 'Calculando...' : 'Calcular frete'}</button>
              </div>
              <a className="small" href="https://buscacepinter.correios.com.br/app/endereco/index.php" target="_blank" rel="noopener">Não sei meu CEP</a>
              {quoteError && <p className="alert error small">{quoteError}</p>}
              <ShipOptions s={frete} />
            </>) : (
              <p className="muted small">O valor da entrega é combinado com você pelo WhatsApp depois da compra. Agora você paga só os produtos.</p>
            )}
            {needsAddress && (st.frete ? !!validQuote : true) && (
              <div className="form-grid" style={{ marginTop: 12 }}>
                {!st.frete && <label>CEP<input required inputMode="numeric" autoComplete="postal-code" maxLength={9} value={cep} onChange={e => setCep(e.target.value)} /></label>}
                <label>Rua / avenida<input required autoComplete="address-line1" value={f.rua} onChange={set('rua')} /></label>
                <label>Número<input required value={f.numero} onChange={set('numero')} /></label>
                <label>Complemento<input autoComplete="address-line2" placeholder="Apto, bloco, referência" value={f.complemento} onChange={set('complemento')} /></label>
                <label>Bairro<input required value={f.bairro} onChange={set('bairro')} /></label>
                <label>Cidade<input required autoComplete="address-level2" value={f.cidade} onChange={set('cidade')} /></label>
                <label>Estado (UF)<input required maxLength={2} autoComplete="address-level1" value={f.uf} onChange={e => setF({ ...f, uf: e.target.value.toUpperCase() })} /></label>
              </div>
            )}
            {pickup && <p className="muted small">Combinamos o dia e o local da retirada pelo seu WhatsApp quando o pedido ficar pronto.</p>}
          </fieldset>

          <fieldset className="panel">
            <legend>Pagamento</legend>
            <div className="ship-options">
              {st.mercadopago && (
                <label className={`ship-option${pay === 'mercadopago' ? ' on' : ''}`}>
                  <input type="radio" name="pagamento" checked={pay === 'mercadopago'} onChange={() => setPay('mercadopago')} />
                  <span className="ship-name">PIX, cartão de crédito ou boleto
                    <span className="muted small">Pagamento seguro pelo Mercado Pago. Cartão em até 12x. A confirmação é automática.</span></span>
                  <span />
                </label>
              )}
              {st.pix && (
                <label className={`ship-option${pay === 'pix' ? ' on' : ''}`}>
                  <input type="radio" name="pagamento" checked={pay === 'pix'} onChange={() => setPay('pix')} />
                  <span className="ship-name">PIX direto para a loja
                    <span className="muted small">Mostramos o QR Code e o PIX copia e cola na próxima tela. Conferimos o pagamento e avisamos você.</span></span>
                  <span />
                </label>
              )}
            </div>
          </fieldset>
        </div>

        <aside className="panel cart-summary checkout-summary">
          <h3>Resumo</h3>
          <ul className="checkout-items">
            {cart.items.map(i => (
              <li key={i.key}>
                <span>{i.qty}x {i.name}
                  {i.option && <span className="muted small"> · {i.option2 && i.option_label ? `${i.option_label}: ` : ''}{i.option}</span>}
                  {i.option2 && <span className="muted small"> · {i.option2_label ? `${i.option2_label}: ` : ''}{i.option2}</span>}
                  {i.note && <span className="muted small"> · {i.note}</span>}</span>
                <strong>{money(i.qty * i.price)}</strong>
              </li>
            ))}
          </ul>
          <div className="cart-total-row"><span>Produtos</span><strong>{money(cart.total)}</strong></div>
          {st.frete && <div className="cart-total-row"><span>Entrega</span><strong>{ship ? shipPriceLabel(ship) : 'calcule o frete'}</strong></div>}
          <div className="cart-total-row"><span>Total</span><strong className="price big">{money(grand)}</strong></div>
          {error && <p className="alert error small">{error}</p>}
          <button className="btn btn-primary btn-lg cart-finish" disabled={busy || (st.frete && !ship)}>
            {busy ? 'Registrando o pedido...' : pay === 'mercadopago' ? 'Fazer pedido e ir para o pagamento' : 'Fazer pedido e pagar com PIX'}
          </button>
          <p className="muted small">Os preços e o frete são conferidos de novo ao registrar o pedido.</p>
        </aside>
      </form>
    </section>
  )
}
