import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Category, Product } from '../lib/types'
import { money, normalizeSearch } from '../lib/format'
import { ProductImage } from '../components/ProductImage'
import { useStoreSettings } from '../lib/useStoreSettings'
import InstagramStrip from './InstagramStrip'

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

  const filtered = useMemo(() => {
    if (!products) return []
    const term = normalizeSearch(q)
    const catId = categories.find(c => c.slug === cat)?.id
    return products.filter(p =>
      (!cat || p.category_id === catId) &&
      (!term || normalizeSearch(`${p.name} ${p.description ?? ''}`).includes(term)))
  }, [products, categories, q, cat])

  const usedCats = categories.filter(c => products?.some(p => p.category_id === c.id))

  function setParam(k: string, v: string) {
    const next = new URLSearchParams(params)
    if (v) next.set(k, v); else next.delete(k)
    setParams(next, { replace: true })
  }

  return (
    <>
      <section className="hero">
        <h1>{s.tagline || 'Ideias que ganham forma em impressão 3D'}</h1>
        <p>Produtos prontos e peças personalizadas feitas com cuidado pela {s.company_name}.</p>
        <input className="search" type="search" placeholder="Buscar produtos..." value={q}
          onChange={e => setParam('q', e.target.value)} aria-label="Buscar produtos" />
      </section>

      {usedCats.length > 0 && (
        <nav className="chips" aria-label="Categorias">
          <button className={`chip ${!cat ? 'active' : ''}`} onClick={() => setParam('categoria', '')}>Todos</button>
          {usedCats.map(c => (
            <button key={c.id} className={`chip ${cat === c.slug ? 'active' : ''}`} onClick={() => setParam('categoria', c.slug)}>{c.name}</button>
          ))}
        </nav>
      )}

      {error && <div className="alert error">Não foi possível carregar os produtos: {error}</div>}
      {!products && !error && <div className="grid">{Array.from({ length: 6 }, (_, i) => <div key={i} className="card skeleton" />)}</div>}
      {products && products.length === 0 && <p className="empty">Em breve novos produtos por aqui.</p>}
      {products && products.length > 0 && filtered.length === 0 && <p className="empty">Nenhum produto encontrado para sua busca.</p>}

      <div className="grid">
        {filtered.map(p => (
          <Link key={p.id} to={`/produto/${p.slug}`} className="card product-card">
            <div className="product-thumb">
              <ProductImage path={p.image_path} alt={p.name} />
              {!p.available && <span className="badge badge-muted">Sob encomenda</span>}
            </div>
            <div className="product-info">
              <h3>{p.name}</h3>
              <span className="price">{money(p.price)}</span>
            </div>
          </Link>
        ))}
      </div>
      {s.show_instagram !== false && <InstagramStrip handle={s.instagram} />}
    </>
  )
}
