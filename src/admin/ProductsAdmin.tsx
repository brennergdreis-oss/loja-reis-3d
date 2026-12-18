import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { supabase, friendlyError, IMAGE_BUCKET } from '../lib/supabase'
import type { Category, Product } from '../lib/types'
import { money, normalizeSearch, parseNumber } from '../lib/format'
import { compressImage } from '../lib/images'
import { ProductImage } from '../components/ProductImage'
import { useToast } from '../components/Toast'
import InstagramPublish from './InstagramPublish'

type Draft = {
  id?: string; name: string; description: string; price: string; category_id: string
  available: boolean; published: boolean; makerworld_url: string; image_path: string | null
}
const empty: Draft = { name: '', description: '', price: '', category_id: '', available: true, published: true, makerworld_url: '', image_path: null }

export default function ProductsAdmin() {
  const toast = useToast()
  const [products, setProducts] = useState<Product[] | null>(null)
  const [categories, setCategories] = useState<Category[]>([])
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<Draft | null>(null)
  const [igProduct, setIgProduct] = useState<{ product: Product; mode: 'feed' | 'story' } | null>(null)

  async function load() {
    const [p, c] = await Promise.all([
      supabase.from('products').select('*').order('name'),
      supabase.from('categories').select('*').order('sort_order').order('name'),
    ])
    if (p.error || c.error) { toast(friendlyError(p.error ?? c.error), 'error'); setProducts([]); return }
    setProducts(p.data as Product[]); setCategories(c.data as Category[])
  }
  useEffect(() => { load() }, [])

  const list = useMemo(() => (products ?? []).filter(p => normalizeSearch(p.name).includes(normalizeSearch(q))), [products, q])
  const catName = (id: string | null) => categories.find(c => c.id === id)?.name ?? 'Sem categoria'

  async function quickToggle(p: Product, field: 'available' | 'published') {
    const { error } = await supabase.from('products').update({ [field]: !p[field] }).eq('id', p.id)
    if (error) return toast(friendlyError(error), 'error')
    setProducts(ps => ps!.map(x => x.id === p.id ? { ...x, [field]: !p[field] } : x))
  }

  async function remove(p: Product) {
    if (!confirm(`Excluir o produto "${p.name}"? Esta ação não pode ser desfeita.`)) return
    const { error } = await supabase.from('products').delete().eq('id', p.id)
    if (error) return toast(friendlyError(error), 'error')
    if (p.image_path) await supabase.storage.from(IMAGE_BUCKET).remove([p.image_path])
    toast('Produto excluído.')
    setProducts(ps => ps!.filter(x => x.id !== p.id))
  }

  return (
    <section>
      <div className="page-head">
        <h1>Produtos</h1>
        <button className="btn btn-primary" onClick={() => setEditing({ ...empty })}>+ Novo produto</button>
      </div>
      <input className="search small" type="search" placeholder="Buscar produto..." value={q} onChange={e => setQ(e.target.value)} />
      {!products && <p className="muted">Carregando...</p>}
      {products && products.length === 0 && <p className="empty">Nenhum produto cadastrado ainda. Clique em “Novo produto”.</p>}
      <div className="admin-list">
        {list.map(p => (
          <div key={p.id} className="admin-row">
            <ProductImage path={p.image_path} alt={p.name} className="thumb" />
            <div className="grow">
              <strong>{p.name}</strong>
              <div className="muted small">{catName(p.category_id)} · {money(p.price)}</div>
              <div className="row-tags">
                <button className={`tag ${p.available ? 'tag-green' : 'tag-muted'}`} onClick={() => quickToggle(p, 'available')} title="Alternar disponibilidade">
                  {p.available ? 'Disponível' : 'Sob encomenda'}</button>
                <button className={`tag ${p.published ? 'tag-blue' : 'tag-muted'}`} onClick={() => quickToggle(p, 'published')} title="Mostrar/ocultar na loja">
                  {p.published ? 'Na loja' : 'Oculto'}</button>
              </div>
            </div>
            <div className="row-actions">
              <button className="btn btn-outline" onClick={() => setEditing({
                id: p.id, name: p.name, description: p.description ?? '', price: String(p.price).replace('.', ','),
                category_id: p.category_id ?? '', available: p.available, published: p.published,
                makerworld_url: p.makerworld_url ?? '', image_path: p.image_path,
              })}>Editar</button>
              <button className="btn btn-outline" disabled={!p.image_path} title={p.image_path ? 'Publicar no Instagram' : 'Adicione uma foto para publicar'} onClick={() => setIgProduct({ product: p, mode: 'feed' })}>Instagram</button>
              <button className="btn btn-outline" disabled={!p.image_path} title={p.image_path ? 'Publicar como Story no Instagram' : 'Adicione uma foto para publicar'} onClick={() => setIgProduct({ product: p, mode: 'story' })}>Story</button>
              <button className="btn btn-danger-outline" onClick={() => remove(p)}>Excluir</button>
            </div>
          </div>
        ))}
      </div>
      {igProduct && <InstagramPublish product={igProduct.product} mode={igProduct.mode} onClose={() => setIgProduct(null)} />}
      {editing && <ProductForm draft={editing} categories={categories} onClose={() => setEditing(null)}
        onSaved={() => { setEditing(null); load() }} />}
    </section>
  )
}

function ProductForm({ draft, categories, onClose, onSaved }: {
  draft: Draft; categories: Category[]; onClose: () => void; onSaved: () => void
}) {
  const toast = useToast()
  const [d, setD] = useState<Draft>(draft)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [removePhoto, setRemovePhoto] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD(x => ({ ...x, [k]: v }))

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    const price = parseNumber(d.price)
    if (!d.name.trim()) return setError('Informe o nome do produto.')
    if (Number.isNaN(price) || price < 0) return setError('Valor de venda inválido.')
    const mw = d.makerworld_url.trim()
    if (mw && !/^https:\/\//i.test(mw)) return setError('O link do MakerWorld deve começar com https://')
    setBusy(true)
    try {
      let image_path = removePhoto ? null : d.image_path
      let uploaded: string | null = null
      if (file) {
        const blob = await compressImage(file)
        uploaded = `produtos/${crypto.randomUUID()}.jpg`
        const up = await supabase.storage.from(IMAGE_BUCKET).upload(uploaded, blob, { contentType: 'image/jpeg', cacheControl: '31536000' })
        if (up.error) throw up.error
        image_path = uploaded
      }
      const row = {
        name: d.name.trim(), description: d.description.trim() || null, price: Math.round(price * 100) / 100,
        category_id: d.category_id || null, available: d.available, published: d.published,
        makerworld_url: mw || null, image_path,
      }
      const res = d.id
        ? await supabase.from('products').update(row).eq('id', d.id)
        : await supabase.from('products').insert(row)
      if (res.error) {
        if (uploaded) await supabase.storage.from(IMAGE_BUCKET).remove([uploaded])
        throw res.error
      }
      // remove a foto antiga só depois de salvar com sucesso
      if (d.image_path && d.image_path !== image_path) await supabase.storage.from(IMAGE_BUCKET).remove([d.image_path])
      toast(d.id ? 'Produto atualizado.' : 'Produto cadastrado.')
      onSaved()
    } catch (err) {
      setError(friendlyError(err))
    } finally { setBusy(false) }
  }

  const shownPhoto = preview ?? (removePhoto ? null : d.image_path)

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="modal" onSubmit={submit}>
        <h2>{d.id ? 'Editar produto' : 'Novo produto'}</h2>
        <div className="photo-field">
          {preview ? <img src={preview} alt="" className="photo-preview" />
            : <ProductImage path={shownPhoto} alt="" className="photo-preview" />}
          <div className="photo-actions">
            <label className="btn btn-outline">
              {shownPhoto ? 'Trocar foto' : 'Adicionar foto'}
              <input type="file" accept="image/*" hidden onChange={e => {
                const f = e.target.files?.[0]; if (!f) return
                setFile(f); setRemovePhoto(false); setPreview(URL.createObjectURL(f))
              }} />
            </label>
            {shownPhoto && <button type="button" className="btn btn-danger-outline" onClick={() => {
              setFile(null); setPreview(null); setRemovePhoto(true)
            }}>Remover foto</button>}
            <span className="muted small">A foto é opcional.</span>
          </div>
        </div>
        <label>Nome *<input required value={d.name} onChange={e => set('name', e.target.value)} /></label>
        <label>Descrição<textarea rows={4} value={d.description} onChange={e => set('description', e.target.value)} /></label>
        <div className="form-grid">
          <label>Valor de venda (R$) *<input required inputMode="decimal" placeholder="0,00" value={d.price} onChange={e => set('price', e.target.value)} /></label>
          <label>Categoria
            <select value={d.category_id} onChange={e => set('category_id', e.target.value)}>
              <option value="">Sem categoria</option>
              {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        </div>
        <label>Link do MakerWorld (opcional)<input type="url" placeholder="https://makerworld.com/..." value={d.makerworld_url} onChange={e => set('makerworld_url', e.target.value)} /></label>
        <div className="checks">
          <label className="check"><input type="checkbox" checked={d.available} onChange={e => set('available', e.target.checked)} /> Disponível a pronta entrega</label>
          <label className="check"><input type="checkbox" checked={d.published} onChange={e => set('published', e.target.checked)} /> Mostrar na loja</label>
        </div>
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button>
        </div>
      </form>
    </div>
  )
}
