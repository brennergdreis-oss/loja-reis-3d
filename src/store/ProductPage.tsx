import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Category, Product } from '../lib/types'
import { money } from '../lib/format'
import { ProductImage } from '../components/ProductImage'
import { useStoreSettings } from '../lib/useStoreSettings'
import Reviews from './Reviews'
import { MAX_QTY, useCart } from '../lib/cart'
import { ChoiceButtons, article } from './ChoiceButtons'
import { trackAddToCart, trackView } from '../lib/metaPixel'

/** Vai escrito no pedido, para a produção saber que não foi esquecimento. */
const NO_NAME = 'Sem nome'

export default function ProductPage() {
  const { slug } = useParams()
  const s = useStoreSettings()
  const [p, setP] = useState<Product | null | undefined>(undefined)
  const [cat, setCat] = useState<Category | null>(null)
  const [versions, setVersions] = useState<Product[]>([])
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [choice, setChoice] = useState('')
  const [needChoice, setNeedChoice] = useState(false)
  const [choice2, setChoice2] = useState('')
  const [needChoice2, setNeedChoice2] = useState(false)
  const [note, setNote] = useState('')
  const [noName, setNoName] = useState(false)
  const [needName, setNeedName] = useState(false)
  const [qty, setQty] = useState(1)
  const [added, setAdded] = useState(false)
  const cart = useCart()
  const navigate = useNavigate()

  useEffect(() => {
    let live = true
    supabase.from('products').select('*').eq('slug', slug ?? '').eq('published', true).maybeSingle()
      .then(async ({ data, error }) => {
        if (!live) return
        if (error) { setError(friendlyError(error)); return }
        const prod = data as Product | null
        setP(prod); setAdded(false)
        // Ao trocar de versão, mantém as escolhas que a nova versão também tem.
        setChoice(c => prod?.option_values?.includes(c) ? c : '')
        setChoice2(c => prod?.option2_values?.includes(c) ? c : '')
        if (data) trackView({ product_id: data.id, qty: 1, price: Number(data.price) })
        if (data?.category_id) {
          const c = await supabase.from('categories').select('*').eq('id', data.category_id).maybeSingle()
          if (live) setCat((c.data as Category) ?? null)
        }
        if (prod?.version_label) {
          const root = prod.version_of ?? prod.id
          const v = await supabase.from('products').select('*').eq('published', true).or(`id.eq.${root},version_of.eq.${root}`).order('price')
          if (live) setVersions((v.data as Product[] | null) ?? [])
        } else setVersions([])
      })
    return () => { live = false }
  }, [slug])

  useEffect(() => { if (p) document.title = `${p.name} | ${s.store_name}` }, [p, s])

  if (error) return <div className="alert error">{error}</div>
  if (p === undefined) return <div className="card skeleton tall" />
  if (p === null) return <div className="empty"><p>Produto não encontrado.</p><Link to="/" className="btn">Ver catálogo</Link></div>

  const url = window.location.href
  const options = p.option_values ?? []
  const label = p.option_label || 'Opção'
  const pickLabel = `Escolha ${article(label)} ${label.toLowerCase()}`
  // Poucas opções sem foto (ex.: cores) viram botões; listas longas ou com foto seguem na lista.
  const asButtons = options.length <= 8 && !options.some(o => p.option_images?.[o])
  // Segunda escolha (ex.: cor da faixa): aparece depois da primeira.
  const options2 = p.option2_values ?? []
  const label2 = p.option2_label || 'Opção'
  const pickLabel2 = `Escolha ${article(label2)} ${label2.toLowerCase()}`
  // Campo de nome (ex.: "Nome para personalizar a caneca"): preenche ou marca "Sem nome".
  const asksName = /^nome\b/i.test(p.note_label?.trim() ?? '')
  const noteValue = asksName && noName ? NO_NAME : note

  /** Põe no carrinho; devolve false se falta a escolha ou o nome. */
  function addToCart(): boolean {
    const missingChoice = options.length > 0 && !choice
    const missingName = asksName && !noteValue.trim()
    const missingChoice2 = options2.length > 0 && !choice2
    setNeedChoice(missingChoice); setNeedChoice2(missingChoice2); setNeedName(missingName)
    if (missingChoice || missingChoice2 || missingName) return false
    cart.add({
      product_id: p!.id, slug: p!.slug, name: p!.name, price: Number(p!.price),
      image_path: (choice && p!.option_images?.[choice]) || p!.image_path,
      option_label: options.length ? label : null, option: choice || null,
      option2_label: options2.length ? label2 : null, option2: choice2 || null,
      note_label: p!.note_label ?? null, note: p!.note_label ? noteValue : null,
    }, qty)
    trackAddToCart({ product_id: p!.id, qty, price: Number(p!.price) })
    return true
  }

  async function share() {
    const data = { title: p!.name, text: `${p!.name} - ${money(p!.price)} | ${s.store_name}`, url }
    if (navigator.share) {
      try { await navigator.share(data) } catch { /* cancelado */ }
    } else {
      await navigator.clipboard.writeText(url)
      setCopied(true); setTimeout(() => setCopied(false), 2500)
    }
  }

  return (
    <article className="product-page">
      <Link to="/" className="back">← Voltar ao catálogo</Link>
      <div className="product-layout">
        <div className="product-photo"><ProductImage path={(choice && p.option_images?.[choice]) || p.image_path || (options.length ? p.option_images?.[options[0]] ?? null : null)} alt={choice ? `${p.name} - ${choice}` : p.name} /></div>
        <div className="product-details">
          {cat && <Link className="chip small" to={`/?categoria=${cat.slug}`}>{cat.name}</Link>}
          <h1>{p.name}</h1>
          <div className="price big">{money(p.price)}</div>
          <span className={`badge ${p.available ? 'badge-green' : 'badge-muted'}`}>{p.available ? 'Disponível' : 'Sob encomenda'}</span>
          {versions.length > 1 && versions.some(v => v.id === p.id) && (
            <fieldset className="choice-pick">
              <legend>Escolha a versão</legend>
              <div className="choice-btns">
                {versions.map(v => (
                  <button type="button" key={v.id} className="choice-btn" aria-pressed={v.id === p.id}
                    onClick={() => { if (v.id !== p.id) navigate(`/produto/${v.slug}`, { replace: true, preventScrollReset: true }) }}>
                    {v.version_label || v.name} · {money(v.price)}
                  </button>))}
              </div>
            </fieldset>
          )}
          {p.description && <p className="description">{p.description}</p>}
          {options.length > 0 && asButtons && (
            <ChoiceButtons title={pickLabel} options={options} value={choice} error={needChoice}
              onPick={o => { setChoice(o); setNeedChoice(false); setNeedChoice2(false) }} />
          )}
          {options.length > 0 && !asButtons && (
            <label className="option-pick">{pickLabel} *
              <select value={choice} aria-invalid={needChoice && !choice} onChange={e => { setChoice(e.target.value); setNeedChoice(false) }}>
                <option value="">Selecione...</option>
                {options.map(o => <option key={o} value={o}>{o}</option>)}
              </select>
              {options.some(o => p.option_images?.[o]) && (
                <div className="option-thumbs" role="list">
                  {options.filter(o => p.option_images?.[o]).map(o => (
                    <button type="button" key={o} role="listitem" className={`option-thumb-btn ${choice === o ? 'active' : ''}`} title={o}
                      onClick={e => { e.preventDefault(); setChoice(o); setNeedChoice(false) }}>
                      <ProductImage path={p.option_images![o]} alt={o} />
                      <span>{o}</span>
                    </button>))}
                </div>
              )}
              {needChoice && !choice && <span className="field-error">{pickLabel} para fazer o pedido.</span>}
            </label>
          )}
          {options2.length > 0 && (choice
            ? <ChoiceButtons title={pickLabel2} options={options2} value={choice2} error={needChoice2}
                onPick={o => { setChoice2(o); setNeedChoice2(false) }} />
            : <p className="muted small">Depois você escolhe {article(label2)} {label2.toLowerCase()}.</p>)}
          {p.note_label && (
            <div className="note-pick">
              <label className="option-pick">{p.note_label}{asksName && ' *'}
                <input value={note} maxLength={200} placeholder={asksName && noName ? NO_NAME : 'Escreva aqui'} disabled={asksName && noName}
                  aria-invalid={needName} onChange={e => { setNote(e.target.value); setNeedName(false) }} />
              </label>
              {asksName && (
                <label className="check">
                  <input type="checkbox" checked={noName} onChange={e => { setNoName(e.target.checked); if (e.target.checked) setNote(''); setNeedName(false) }} /> {NO_NAME}
                </label>
              )}
              {needName && <span className="field-error" role="alert">Escreva o nome ou marque "{NO_NAME}" para continuar.</span>}
            </div>
          )}
          <div className="qty-row">
            <span>Quantidade</span>
            <div className="cart-qty">
              <button type="button" className="qty-btn" aria-label="Diminuir" disabled={qty <= 1} onClick={() => setQty(q => Math.max(1, q - 1))}>−</button>
              <input type="number" inputMode="numeric" min={1} max={MAX_QTY} value={qty} aria-label="Quantidade"
                onChange={e => setQty(Math.max(1, Math.min(MAX_QTY, Math.floor(Number(e.target.value)) || 1)))} />
              <button type="button" className="qty-btn" aria-label="Aumentar" disabled={qty >= MAX_QTY} onClick={() => setQty(q => Math.min(MAX_QTY, q + 1))}>+</button>
            </div>
          </div>
          <div className="actions">
            <button type="button" className="btn btn-primary btn-lg" onClick={() => { if (addToCart()) { setAdded(true); setQty(1) } }}>Adicionar ao carrinho</button>
            <button type="button" className="btn btn-whats btn-lg" onClick={() => { if (addToCart()) navigate('/carrinho') }}>Comprar agora</button>
            <button className="btn btn-outline btn-lg" onClick={share}>{copied ? 'Link copiado!' : 'Compartilhar'}</button>
          </div>
          {added && (
            <div className="added-note" role="status">
              Produto adicionado ao carrinho. <Link to="/carrinho">Ver carrinho e finalizar</Link> ou <Link to="/">continuar comprando</Link>.
            </div>
          )}
        </div>
      </div>
      <Reviews productId={p.id} />
    </article>
  )
}
