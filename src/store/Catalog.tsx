import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Category, Product } from '../lib/types'
import { money, normalizeSearch, waLink } from '../lib/format'
import { ProductImage } from '../components/ProductImage'
import { useStoreSettings } from '../lib/useStoreSettings'
import InstagramStrip from './InstagramStrip'
import Reviews from './Reviews'

const STEPS = [
  { t: 'Escolha sua peça', d: 'Navegue pelo catálogo, escolha o modelo, a opção e a quantidade.' },
  { t: 'Pague com segurança', d: 'PIX ou cartão pelo Mercado Pago, direto aqui no site.' },
  { t: 'Imprimimos para você', d: 'Sua peça ganha forma na impressora 3D, camada por camada, com acabamento conferido.' },
  { t: 'Chega até você', d: 'Enviamos para todo o Brasil. Acompanhe tudo em Acompanhar pedido.' },
]

export default function Catalog() {
  const s = useStoreSettings()
  const [products, setProducts] = useState<Product[] | null>(null)
  const [categories, setCategories] = useState<Category[]>([])
  const [error, setError] = useState<string | null>(null)
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const cat = params.get('categoria') ?? ''

  useEffect(() => {
    document.title = `${s.store_name} | ${s.company_name}`
  }, [s])

  useEffect(() => {
    Promise.all([
      supabase.from('products').select('*').eq('published', true).order('name'),
      supabase.from('categories').select('*').order('sort_order').order('name'),
    ]).then(([p, c]) => {
      if (p.error || c.error) { setError(friendlyError(p.error ?? c.error)); return }
      setProducts(p.data as Product[]); setCategories(c.data as Category[])
    }).catch(e => setError(friendlyError(e)))
  }, [])

  // Versões do mesmo produto (ex.: Simples e Completo) aparecem num cartão só, o do principal.
  const cards = useMemo(() => {
    const ids = new Set((products ?? []).map(p => p.id))
    return (products ?? []).filter(p => !p.version_of || !ids.has(p.version_of))
      .map(p => ({ p, versions: [p, ...(products ?? []).filter(v => v.version_of === p.id)] }))
  }, [products])

  const filtered = useMemo(() => {
    const term = normalizeSearch(q)
    const catId = categories.find(c => c.slug === cat)?.id
    return cards.filter(({ p, versions }) =>
      (!cat || p.category_id === catId) &&
      (!term || versions.some(v => normalizeSearch(`${v.name} ${v.description ?? ''}`).includes(term))))
  }, [cards, categories, q, cat])

  const usedCats = categories.filter(c => products?.some(p => p.category_id === c.id))
  // vitrine do topo: um produto com foto de cada categoria (até 3)
  const showcase = useMemo(() => {
    const withPhoto = cards.map(c => c.p).filter(p => p.image_path)
    const picked: Product[] = []
    for (const c of usedCats) {
      const p = withPhoto.find(x => x.category_id === c.id)
      if (p) picked.push(p)
      if (picked.length === 3) break
    }
    for (const p of withPhoto) { if (picked.length >= 3) break; if (!picked.includes(p)) picked.push(p) }
    return picked
  }, [cards, usedCats])

  function setParam(k: string, v: string) {
    const next = new URLSearchParams(params)
    if (v) next.set(k, v); else next.delete(k)
    setParams(next, { replace: true })
  }

  const custom = waLink(s.whatsapp, 'Olá! Quero fazer uma peça personalizada em impressão 3D.')

  return (
    <>
      <section className="hero">
        <div className="hero-bed" aria-hidden="true" />
        <div className="hero-text">
          <span className="eyebrow"><span className="eyebrow-dot" />Impressão 3D sob encomenda</span>
          <h1>{s.tagline || <>Ideias que ganham forma, <span className="hl">camada por camada</span>.</>}</h1>
          <p>Decoração, presentes, brinquedos articulados e peças personalizadas, feitos com cuidado pela {s.company_name}.</p>
          <div className="hero-search">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
            <input className="search" type="search" placeholder="Buscar: presépio, caneca, dinossauro..." value={q}
              onChange={e => setParam('q', e.target.value)} aria-label="Buscar produtos" />
          </div>
          <div className="hero-ctas">
            <a href="#produtos" className="btn btn-primary btn-lg">Ver produtos</a>
            <a href={custom} target="_blank" rel="noopener" className="btn btn-ghost btn-lg">Quero uma peça personalizada</a>
          </div>
        </div>
        <div className="hero-art" aria-hidden={showcase.length === 0}>
          {showcase.map((p, i) => (
            <Link key={p.id} to={`/produto/${p.slug}`} className={`float-card fc-${i}`} tabIndex={-1}>
              <ProductImage path={p.image_path} alt={p.name} />
            </Link>
          ))}
          <div className="nozzle" aria-hidden="true"><span /></div>
        </div>
      </section>

      <ul className="perks">
        <li><span className="perk-ic">💳</span><div><strong>PIX ou cartão</strong><small>Pagamento seguro pelo Mercado Pago</small></div></li>
        <li><span className="perk-ic">📦</span><div><strong>Envio para todo o Brasil</strong><small>Frete calculado no carrinho pelo CEP</small></div></li>
        <li><span className="perk-ic">🎨</span><div><strong>Feito sob encomenda</strong><small>Cada peça é impressa especialmente para você</small></div></li>
        <li><span className="perk-ic">💬</span><div><strong>Atendimento no WhatsApp</strong><small>Tire dúvidas e peça orçamentos</small></div></li>
      </ul>

      <section id="produtos" className="catalog">
        <div className="section-intro">
          <div>
            <span className="kicker">Catálogo</span>
            <h2>{q ? `Resultados para "${q}"` : 'Nossos produtos'}</h2>
          </div>
          {products && <span className="count">{filtered.length} {filtered.length === 1 ? 'produto' : 'produtos'}</span>}
        </div>

        {usedCats.length > 0 && (
          <nav className="chips" aria-label="Categorias">
            <button className={`chip ${!cat ? 'active' : ''}`} onClick={() => setParam('categoria', '')}>Todos</button>
            {usedCats.map(c => (
              <button key={c.id} className={`chip ${cat === c.slug ? 'active' : ''}`} onClick={() => setParam('categoria', c.slug)}>{c.name}</button>
            ))}
          </nav>
        )}

        {error && <div className="alert error">Não foi possível carregar os produtos: {error}</div>}
        {!products && !error && <div className="grid">{Array.from({ length: 8 }, (_, i) => <div key={i} className="card skeleton" />)}</div>}
        {products && products.length === 0 && <p className="empty">Em breve novos produtos por aqui.</p>}
        {products && products.length > 0 && filtered.length === 0 && (
          <div className="empty">
            <p>Nenhum produto encontrado para sua busca.</p>
            <a className="btn btn-outline" href={custom} target="_blank" rel="noopener">Pedir uma peça personalizada</a>
          </div>
        )}

        <div className="grid">
          {filtered.map(({ p, versions }) => (
            <Link key={p.id} to={`/produto/${p.slug}`} className="card product-card">
              <div className="product-thumb">
                <ProductImage path={p.image_path} alt={p.name} />
                {!p.available && <span className="badge badge-order">Sob encomenda</span>}
              </div>
              <div className="product-info">
                <h3>{p.name}</h3>
                <div className="product-foot">
                  <span className="price">{versions.some(v => Number(v.price) !== Number(p.price)) && <small>a partir de </small>}{money(Math.min(...versions.map(v => Number(v.price))))}</span>
                  <span className="see" aria-hidden="true">Ver →</span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      </section>

      <section id="como-funciona" className="how">
        <span className="kicker">Como funciona</span>
        <h2>Do clique até a sua casa</h2>
        <ol className="steps">
          {STEPS.map((st, i) => (
            <li key={st.t} className="step">
              <span className="step-n">{i + 1}</span>
              <h3>{st.t}</h3>
              <p>{st.d}</p>
            </li>
          ))}
        </ol>
      </section>

      <Reviews />

      <section className="custom-cta">
        <div className="custom-layers" aria-hidden="true" />
        <div className="custom-text">
          <span className="kicker light">Peça personalizada</span>
          <h2>Tem uma ideia? A gente imprime.</h2>
          <p>Presentes, lembrancinhas, decoração com o seu tema ou uma peça sob medida. Mande sua ideia, foto ou medida pelo WhatsApp e receba um orçamento.</p>
        </div>
        <a className="btn btn-whats btn-lg" href={custom} target="_blank" rel="noopener">Pedir orçamento no WhatsApp</a>
      </section>

      {s.show_instagram !== false && <InstagramStrip handle={s.instagram} />}
    </>
  )
}
