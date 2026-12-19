import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Category, Product } from '../lib/types'
import { money, waLink } from '../lib/format'
import { ProductImage } from '../components/ProductImage'
import { useStoreSettings } from '../lib/useStoreSettings'

export default function ProductPage() {
  const { slug } = useParams()
  const s = useStoreSettings()
  const [p, setP] = useState<Product | null | undefined>(undefined)
  const [cat, setCat] = useState<Category | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [choice, setChoice] = useState('')
  const [needChoice, setNeedChoice] = useState(false)
  const [note, setNote] = useState('')

  useEffect(() => {
    supabase.from('products').select('*').eq('slug', slug ?? '').eq('published', true).maybeSingle()
      .then(async ({ data, error }) => {
        if (error) { setError(friendlyError(error)); return }
        setP(data as Product | null)
        if (data?.category_id) {
          const c = await supabase.from('categories').select('*').eq('id', data.category_id).maybeSingle()
          setCat((c.data as Category) ?? null)
        }
      })
  }, [slug])

  useEffect(() => { if (p) document.title = `${p.name} | ${s.store_name}` }, [p, s])

  if (error) return <div className="alert error">{error}</div>
  if (p === undefined) return <div className="card skeleton tall" />
  if (p === null) return <div className="empty"><p>Produto não encontrado.</p><Link to="/" className="btn">Ver catálogo</Link></div>

  const url = window.location.href
  const options = p.option_values ?? []
  const label = p.option_label || 'Opção'
  const msg = `Olá! Tenho interesse no produto "${p.name}" (${money(p.price)}).${choice ? `\n${label}: ${choice}` : ''}${p.note_label && note.trim() ? `\n${p.note_label}: ${note.trim()}` : ''}\n${url}`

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
          {p.description && <p className="description">{p.description}</p>}
          {options.length > 0 && (
            <label className="option-pick">Escolha o {label.toLowerCase()} *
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
              {needChoice && !choice && <span className="field-error">Escolha o {label.toLowerCase()} para fazer o pedido.</span>}
            </label>
          )}
          {p.note_label && (
            <label className="option-pick">{p.note_label}
              <input value={note} maxLength={200} placeholder="Escreva aqui" onChange={e => setNote(e.target.value)} />
            </label>
          )}
          <div className="actions">
            <a className="btn btn-whats btn-lg" href={waLink(s.whatsapp, msg)} target="_blank" rel="noopener"
              onClick={e => { if (options.length > 0 && !choice) { e.preventDefault(); setNeedChoice(true) } }}>Pedir pelo WhatsApp</a>
            <button className="btn btn-outline btn-lg" onClick={share}>{copied ? 'Link copiado!' : 'Compartilhar'}</button>
          </div>
          {p.makerworld_url && (
            <a className="makerworld" href={p.makerworld_url} target="_blank" rel="noopener">Baixar arquivo no MakerWorld ↗</a>
          )}
        </div>
      </div>
    </article>
  )
}
