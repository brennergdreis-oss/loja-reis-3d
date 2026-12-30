import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { supabase, friendlyError, IMAGE_BUCKET } from '../lib/supabase'
import type { Category, FilamentV, Product, ProductFilament, ProductPart } from '../lib/types'
import { filamentName, fmtGrams } from '../lib/filaments'
import { money, normalizeSearch, parseNumber } from '../lib/format'
import { compressImage } from '../lib/images'
import { ProductImage } from '../components/ProductImage'
import { useToast } from '../components/Toast'
import InstagramPublish from './InstagramPublish'

type Draft = {
  id?: string; name: string; description: string; price: string; category_id: string
  available: boolean; published: boolean; makerworld_url: string; image_path: string | null
  filaments: { filament_id: string; grams: string }[]
  parts: { id?: string; name: string; filament_id: string }[]
  option_label: string; option2_label: string; option2_values: string; note_label: string; version_of: string; version_label: string
  ship: { weight: string; length: string; width: string; height: string }
  options: { name: string; image_path: string | null; file?: File; preview?: string }[]
  real: { path: string | null; option: string; file?: File; preview?: string }[]
}
const empty: Draft = { name: '', description: '', price: '', category_id: '', available: true, published: true, makerworld_url: '', image_path: null, filaments: [], parts: [], option_label: '', option2_label: '', option2_values: '', note_label: '', version_of: '', version_label: '', ship: { weight: '', length: '', width: '', height: '' }, options: [], real: [] }

export default function ProductsAdmin() {
  const toast = useToast()
  const [products, setProducts] = useState<Product[] | null>(null)
  const [categories, setCategories] = useState<Category[]>([])
  const [filaments, setFilaments] = useState<FilamentV[]>([])
  const [recipes, setRecipes] = useState<ProductFilament[]>([])
  const [parts, setParts] = useState<ProductPart[]>([])
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('')
  const [editing, setEditing] = useState<Draft | null>(null)
  const [igProduct, setIgProduct] = useState<{ product: Product; mode: 'feed' | 'story' } | null>(null)

  async function load() {
    const [p, c, f, r, pp] = await Promise.all([
      supabase.from('products').select('*').order('name'),
      supabase.from('categories').select('*').order('sort_order').order('name'),
      supabase.from('filaments_v').select('*').order('brand').order('material').order('color'),
      supabase.from('product_filaments').select('*'),
      supabase.from('product_parts').select('*').order('position'),
    ])
    if (p.error || c.error) { toast(friendlyError(p.error ?? c.error), 'error'); setProducts([]); return }
    setProducts(p.data as Product[]); setCategories(c.data as Category[])
    // estoque de filamentos é opcional para a tela de produtos funcionar
    if (!f.error) setFilaments(f.data as FilamentV[])
    if (!r.error) setRecipes(r.data as ProductFilament[])
    if (!pp.error) setParts(pp.data as ProductPart[])
  }
  useEffect(() => { load() }, [])

  const list = useMemo(() => (products ?? []).filter(p =>
    (!cat || (cat === 'sem' ? !p.category_id : p.category_id === cat)) &&
    normalizeSearch(p.name).includes(normalizeSearch(q))), [products, q, cat])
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
      <div className="filters">
        <input className="search small" type="search" placeholder="Buscar produto..." value={q} onChange={e => setQ(e.target.value)} />
        <select value={cat} onChange={e => setCat(e.target.value)} aria-label="Filtrar por categoria">
          <option value="">Todas as categorias</option>
          {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          {(products ?? []).some(p => !p.category_id) && <option value="sem">Sem categoria</option>}
        </select>
        {(cat || q) && <span className="muted small">{list.length} {list.length === 1 ? 'produto' : 'produtos'}</span>}
      </div>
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
                {(p.option_values?.length ?? 0) > 0 && <span className="tag tag-blue" style={{ cursor: 'default' }} title={p.option_values!.join(', ')}>{p.option_values!.length} opções de {(p.option_label ?? '').toLowerCase()}</span>}
                {p.version_label && <span className="tag tag-blue" style={{ cursor: 'default' }}>Versão {p.version_label}</span>}
                {(() => {
                  const n = parts.filter(x => x.product_id === p.id).length
                  return n > 0 ? <span className="tag tag-blue" style={{ cursor: 'default' }} title={parts.filter(x => x.product_id === p.id).map(x => x.name).join(', ')}>{n} partes</span> : null
                })()}
                {filaments.length > 0 && (() => {
                  const g = recipes.filter(r => r.product_id === p.id).reduce((s, r) => s + Number(r.grams), 0)
                  return g > 0 ? <span className="tag tag-muted" style={{ cursor: 'default' }}>Filamento: {fmtGrams(g)}/un.</span>
                    : <span className="tag tag-red" style={{ cursor: 'default' }} title="Edite o produto para informar o filamento usado">Sem ficha de filamento</span>
                })()}
              </div>
            </div>
            <div className="row-actions">
              <button className="btn btn-outline" onClick={() => setEditing({
                id: p.id, name: p.name, description: p.description ?? '', price: String(p.price).replace('.', ','),
                category_id: p.category_id ?? '', available: p.available, published: p.published,
                makerworld_url: p.makerworld_url ?? '', image_path: p.image_path,
                filaments: recipes.filter(r => r.product_id === p.id).map(r => ({ filament_id: r.filament_id, grams: String(r.grams).replace('.', ',') })),
                parts: parts.filter(x => x.product_id === p.id).map(x => ({ id: x.id, name: x.name, filament_id: x.filament_id ?? '' })),
                option_label: p.option_label ?? '', option2_label: p.option2_label ?? '', option2_values: (p.option2_values ?? []).join(', '), note_label: p.note_label ?? '', version_of: p.version_of ?? '', version_label: p.version_label ?? '',
                ship: { weight: p.ship_weight_g?.toString() ?? '', length: p.ship_length_cm?.toString().replace('.', ',') ?? '', width: p.ship_width_cm?.toString().replace('.', ',') ?? '', height: p.ship_height_cm?.toString().replace('.', ',') ?? '' },
                options: (p.option_values ?? []).map(name => ({ name, image_path: p.option_images?.[name] ?? null })),
                real: (p.real_photos ?? []).map(x => ({ path: x.path, option: x.option ?? '' })),
              })}>Editar</button>
              <button className="btn btn-outline" disabled={!p.image_path} title={p.image_path ? 'Publicar no Instagram' : 'Adicione uma foto para publicar'} onClick={() => setIgProduct({ product: p, mode: 'feed' })}>Instagram</button>
              <button className="btn btn-outline" disabled={!p.image_path} title={p.image_path ? 'Publicar como Story no Instagram' : 'Adicione uma foto para publicar'} onClick={() => setIgProduct({ product: p, mode: 'story' })}>Story</button>
              <button className="btn btn-danger-outline" onClick={() => remove(p)}>Excluir</button>
            </div>
          </div>
        ))}
      </div>
      {igProduct && <InstagramPublish product={igProduct.product} mode={igProduct.mode} onClose={() => setIgProduct(null)} />}
      {editing && <ProductForm draft={editing} products={products ?? []} categories={categories} filaments={filaments} onClose={() => setEditing(null)}
        onSaved={() => { setEditing(null); load() }} />}
    </section>
  )
}

function ProductForm({ draft, products, categories, filaments, onClose, onSaved }: {
  draft: Draft; products: Product[]; categories: Category[]; filaments: FilamentV[]; onClose: () => void; onSaved: () => void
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
    const fil = d.filaments.filter(x => x.filament_id).map(x => ({ filament_id: x.filament_id, grams: Math.round(parseNumber(x.grams) * 100) / 100 }))
    if (fil.some(x => !(x.grams > 0))) return setError('Informe os gramas de cada filamento da ficha.')
    if (new Set(fil.map(x => x.filament_id)).size !== fil.length) return setError('O mesmo filamento aparece duas vezes na ficha. Some os gramas numa linha só.')
    const prt = d.parts.map(x => ({ ...x, name: x.name.trim() }))
    if (prt.some(x => !x.name)) return setError('Dê um nome para cada parte (ex.: Parte branca) ou remova a linha vazia.')
    if (prt.length === 1) return setError('Com uma parte só, o produto é peça inteira: remova a linha ou acrescente as outras partes.')
    const opts = d.options.map(o => ({ ...o, name: o.name.trim() })).filter(o => o.name || o.file || o.image_path)
    const optLabel = d.option_label.trim()
    if (opts.some(o => !o.name)) return setError('Escreva o nome de cada opção (ex.: Cruzeiro) ou remova a linha.')
    if (new Set(opts.map(o => o.name.toLowerCase())).size !== opts.length) return setError('Há opções repetidas na escolha do cliente.')
    if (opts.length && !optLabel) return setError('Informe o que o cliente escolhe (ex.: Clube).')
    if (optLabel && !opts.length) return setError(`Acrescente as opções de ${optLabel.toLowerCase()} ou apague o campo "O cliente escolhe".`)
    const opts2 = d.option2_values.split(/[,;\n]/).map(x => x.trim()).filter(Boolean)
    const opt2Label = d.option2_label.trim()
    if (new Set(opts2.map(x => x.toLowerCase())).size !== opts2.length) return setError('Há opções repetidas na segunda escolha.')
    if (!!opts2.length !== !!opt2Label) return setError('Na segunda escolha, preencha o que o cliente escolhe e as opções, ou deixe os dois vazios.')
    if (opts2.length && !opts.length) return setError('A segunda escolha só funciona junto com a primeira.')
    if (opts2.length && opt2Label.toLowerCase() === optLabel.toLowerCase()) return setError('Dê nomes diferentes para as duas escolhas.')
    if (d.version_of && !d.version_label.trim()) return setError('Dê o nome desta versão (ex.: Completo).')
    const shipNum = (v: string, max: number) => { if (!v.trim()) return null; const n = parseNumber(v); return Number.isNaN(n) || n <= 0 || n > max ? NaN : n }
    const ship = { weight: shipNum(d.ship.weight, 30000), length: shipNum(d.ship.length, 100), width: shipNum(d.ship.width, 100), height: shipNum(d.ship.height, 100) }
    if (Object.values(ship).some(v => Number.isNaN(v))) return setError('Peso (até 30000 g) ou medidas (até 100 cm) da embalagem inválidos.')
    const dims = [ship.length, ship.width, ship.height]
    if (dims.some(v => v == null) && dims.some(v => v != null)) return setError('Informe as três medidas da embalagem (comprimento, largura e altura) ou deixe as três vazias.')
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
      // fotos das opções (ex.: uma foto por clube)
      const optionImages: Record<string, string> = {}
      const newOptionPhotos: string[] = []
      for (const o of opts) {
        if (o.file) {
          const blob = await compressImage(o.file)
          const path = `produtos/${crypto.randomUUID()}.jpg`
          const up = await supabase.storage.from(IMAGE_BUCKET).upload(path, blob, { contentType: 'image/jpeg', cacheControl: '31536000' })
          if (up.error) { if (newOptionPhotos.length) await supabase.storage.from(IMAGE_BUCKET).remove(newOptionPhotos); throw up.error }
          newOptionPhotos.push(path); optionImages[o.name] = path
        } else if (o.image_path) optionImages[o.name] = o.image_path
      }
      // fotos de peças prontas (o robô manda ao cliente)
      const realPhotos: { path: string; option: string | null }[] = []
      for (const x of d.real) {
        const option = opts.some(o => o.name === x.option) ? x.option : null
        if (x.path) { realPhotos.push({ path: x.path, option }); continue }
        if (!x.file) continue
        const path = `produtos/${crypto.randomUUID()}.jpg`
        const up = await supabase.storage.from(IMAGE_BUCKET).upload(path, await compressImage(x.file), { contentType: 'image/jpeg', cacheControl: '31536000' })
        if (up.error) { if (newOptionPhotos.length) await supabase.storage.from(IMAGE_BUCKET).remove(newOptionPhotos); throw up.error }
        newOptionPhotos.push(path); realPhotos.push({ path, option })
      }
      const row = {
        real_photos: realPhotos,
        name: d.name.trim(), description: d.description.trim() || null, price: Math.round(price * 100) / 100,
        category_id: d.category_id || null, available: d.available, published: d.published,
        makerworld_url: mw || null, image_path,
        option_label: opts.length ? optLabel : null, option_values: opts.map(o => o.name), option_images: optionImages,
        option2_label: opts2.length ? opt2Label : null, option2_values: opts2, note_label: d.note_label.trim() || null,
        version_of: d.version_of || null, version_label: d.version_label.trim() || null,
        ship_weight_g: ship.weight == null ? null : Math.round(ship.weight),
        ship_length_cm: ship.length, ship_width_cm: ship.width, ship_height_cm: ship.height,
      }
      const res = d.id
        ? await supabase.from('products').update(row).eq('id', d.id).select('id').single()
        : await supabase.from('products').insert(row).select('id').single()
      if (res.error) {
        const orphan = [...(uploaded ? [uploaded] : []), ...newOptionPhotos]
        if (orphan.length) await supabase.storage.from(IMAGE_BUCKET).remove(orphan)
        throw res.error
      }
      // ficha de filamento (gramas por unidade, usada para baixar o estoque nos pedidos)
      const productId = res.data.id as string
      const changed = JSON.stringify(fil) !== JSON.stringify(draft.filaments.map(x => ({ filament_id: x.filament_id, grams: Math.round(parseNumber(x.grams) * 100) / 100 })))
      if (changed) {
        const del = await supabase.from('product_filaments').delete().eq('product_id', productId)
        if (del.error) throw del.error
        if (fil.length) {
          const ins = await supabase.from('product_filaments').insert(fil.map(x => ({ ...x, product_id: productId })))
          if (ins.error) throw ins.error
        }
      }
      // partes de impressão (mantém o id de cada parte para não perder o andamento nos pedidos)
      const removed = draft.parts.filter(x => x.id && !prt.some(y => y.id === x.id)).map(x => x.id!)
      if (removed.length) {
        const del = await supabase.from('product_parts').delete().in('id', removed)
        if (del.error) throw del.error
      }
      for (const [i, x] of prt.entries()) {
        const row = { product_id: productId, position: i + 1, name: x.name, filament_id: x.filament_id || null }
        const old = draft.parts.find(y => y.id && y.id === x.id)
        if (old && old.name.trim() === x.name && old.filament_id === x.filament_id && draft.parts.indexOf(old) === i) continue
        const r2 = x.id ? await supabase.from('product_parts').update(row).eq('id', x.id) : await supabase.from('product_parts').insert(row)
        if (r2.error) throw r2.error
      }
      // remove a foto antiga só depois de salvar com sucesso
      if (d.image_path && d.image_path !== image_path) await supabase.storage.from(IMAGE_BUCKET).remove([d.image_path])
      const kept = new Set(Object.values(optionImages))
      const oldOptionPhotos = draft.options.map(o => o.image_path).filter((x): x is string => !!x && !kept.has(x))
      if (oldOptionPhotos.length) await supabase.storage.from(IMAGE_BUCKET).remove(oldOptionPhotos)
      const goneReal = draft.real.map(x => x.path).filter((x): x is string => !!x && !realPhotos.some(y => y.path === x))
      if (goneReal.length) await supabase.storage.from(IMAGE_BUCKET).remove(goneReal)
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
        <fieldset className="panel">
          <legend>Escolha do cliente (opcional)</legend>
          <p className="muted small" style={{ marginTop: 0 }}>Para um produto com várias versões (ex.: Caneca personalizada de clubes). Na loja aparece um produto só; o cliente escolhe a opção, a foto troca para a da opção e a escolha vai escrita na mensagem do WhatsApp.</p>
          <label>O cliente escolhe<input placeholder="Ex.: Clube" value={d.option_label} onChange={e => set('option_label', e.target.value)} /></label>
          <div className="fil-rows">
            {d.options.map((o, i) => (
              <div key={i} className="fil-row option-row">
                {o.preview ? <img src={o.preview} alt="" className="option-thumb" /> : <ProductImage path={o.image_path} alt="" className="option-thumb" />}
                <label>Opção {i + 1}<input value={o.name} placeholder="Ex.: Cruzeiro" onChange={e => set('options', d.options.map((y, j) => j === i ? { ...y, name: e.target.value } : y))} /></label>
                <div className="row-actions">
                  <label className="btn btn-outline">{o.preview || o.image_path ? 'Trocar foto' : 'Foto'}
                    <input type="file" accept="image/*" hidden onChange={e => {
                      const f = e.target.files?.[0]; if (!f) return
                      set('options', d.options.map((y, j) => j === i ? { ...y, file: f, preview: URL.createObjectURL(f) } : y))
                    }} /></label>
                  <button type="button" className="btn btn-danger-outline" onClick={() => set('options', d.options.filter((_, j) => j !== i))}>Remover</button>
                </div>
              </div>))}
          </div>
          <div className="row-actions" style={{ marginTop: 8 }}>
            <button type="button" className="btn btn-outline" onClick={() => set('options', [...d.options, { name: '', image_path: null }])}>+ Opção</button>
            <label className="btn btn-outline">+ Várias fotos de uma vez
              <input type="file" accept="image/*" multiple hidden onChange={e => {
                const files = [...(e.target.files ?? [])]; if (!files.length) return
                set('options', [...d.options, ...files.map(f => ({ name: optionNameFromFile(f.name), image_path: null, file: f, preview: URL.createObjectURL(f) }))])
                e.target.value = ''
              }} /></label>
          </div>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <label>Depois, escolhe também (opcional)<input placeholder="Ex.: Cor da faixa" value={d.option2_label} onChange={e => set('option2_label', e.target.value)} /></label>
            <label>Opções, separadas por vírgula<input placeholder="Ex.: Branca, Azul, Preta" value={d.option2_values} onChange={e => set('option2_values', e.target.value)} /></label>
          </div>
          <label style={{ marginTop: 12 }}>Observação do cliente (opcional)<input placeholder="Ex.: Nome para personalizar a caneca" value={d.note_label} onChange={e => set('note_label', e.target.value)} /></label>
          <p className="muted small">Se preencher, a página do produto mostra um campo com esse título para o cliente escrever (ex.: o nome dele), e o texto vai na mensagem do WhatsApp.</p>
          <p className="muted small">Com "Várias fotos de uma vez", cada foto vira uma opção com o nome tirado do arquivo (confira os nomes antes de salvar).</p>
        </fieldset>
        <fieldset className="panel">
          <legend>Versões com preços diferentes (opcional)</legend>
          <p className="muted small" style={{ marginTop: 0 }}>Ex.: Simples e Completo. Cadastre cada versão como um produto, com a foto e o preço dela. No principal, preencha só o nome da versão; nas outras, escolha também o principal. Na loja aparece um produto só, com um botão para cada versão.</p>
          <div className="form-grid">
            <label>Nome desta versão<input placeholder="Ex.: Completo" value={d.version_label} onChange={e => set('version_label', e.target.value)} /></label>
            <label>É outra versão de
              <select value={d.version_of} onChange={e => set('version_of', e.target.value)}>
                <option value="">Nenhum (é o principal)</option>
                {products.filter(x => x.id !== d.id && !x.version_of).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            </label>
          </div>
        </fieldset>
        <fieldset className="panel">
          <legend>Fotos reais da peça (opcional)</legend>
          <p className="muted small" style={{ marginTop: 0 }}>Fotos de peças prontas, tiradas na loja ou enviadas por clientes que autorizaram. Quando o cliente escolhe a opção no WhatsApp, o robô manda uma delas, para mostrar que a peça é de verdade. Vai a foto da mesma opção; se não houver, vai uma marcada como "Serve para todas". A foto de outra opção nunca vai (ex.: o clube rival).</p>
          <div className="fil-rows">
            {d.real.map((x, i) => (
              <div key={x.path ?? x.preview} className="fil-row option-row">
                {x.preview ? <img src={x.preview} alt="" className="option-thumb" /> : <ProductImage path={x.path} alt="" className="option-thumb" />}
                <label>O que aparece na foto {i + 1}<select value={x.option} onChange={e => set('real', d.real.map((y, j) => j === i ? { ...y, option: e.target.value } : y))}>
                  <option value="">Serve para todas</option>
                  {d.options.map(o => o.name.trim()).filter(Boolean).map(n => <option key={n} value={n}>{n}</option>)}
                </select></label>
                <button type="button" className="btn btn-danger-outline" onClick={() => set('real', d.real.filter((_, j) => j !== i))}>Remover</button>
              </div>))}
          </div>
          <label className="btn btn-outline" style={{ marginTop: 8 }}>+ Fotos reais
            <input type="file" accept="image/*" multiple hidden onChange={e => {
              const files = [...(e.target.files ?? [])]; if (!files.length) return
              set('real', [...d.real, ...files.map(f => ({ path: null, option: '', file: f, preview: URL.createObjectURL(f) }))])
              e.target.value = ''
            }} /></label>
        </fieldset>
        <fieldset className="panel">
          <legend>Filamento por unidade</legend>
          {filaments.length === 0 ? <p className="muted small">Cadastre os filamentos no menu Filamentos para montar a ficha deste produto.</p> : <>
            <div className="fil-rows">
              {d.filaments.map((x, i) => (
                <div key={i} className="fil-row">
                  <label>Filamento<select value={x.filament_id} onChange={e => set('filaments', d.filaments.map((y, j) => j === i ? { ...y, filament_id: e.target.value } : y))}>
                    <option value="">Escolha...</option>
                    {filaments.filter(f => f.active || f.id === x.filament_id).map(f => <option key={f.id} value={f.id}>{filamentName(f)}</option>)}
                  </select></label>
                  <label>Gramas<input inputMode="decimal" value={x.grams} placeholder="0" onChange={e => set('filaments', d.filaments.map((y, j) => j === i ? { ...y, grams: e.target.value } : y))} /></label>
                  <button type="button" className="btn btn-danger-outline" onClick={() => set('filaments', d.filaments.filter((_, j) => j !== i))}>Remover</button>
                </div>))}
            </div>
            <button type="button" className="btn btn-outline" style={{ marginTop: 8 }} onClick={() => set('filaments', [...d.filaments, { filament_id: '', grams: '' }])}>+ Filamento</button>
            <p className="muted small">Gramas de cada cor para 1 unidade (veja no Bambu Studio). Quando um pedido com este produto entra em produção, o estoque é baixado automaticamente.</p>
          </>}
        </fieldset>
        <fieldset className="panel">
          <legend>Partes de impressão</legend>
          <p className="muted small" style={{ marginTop: 0 }}>Para peças impressas em etapas (ex.: Papai Noel: parte branca, vermelha, preta e cor de pele). Nos pedidos, cada parte aparece para marcar quando está imprimindo e quando ficou pronta. Deixe vazio se a peça sai inteira de uma vez.</p>
          <div className="fil-rows">
            {d.parts.map((x, i) => (
              <div key={x.id ?? `n${i}`} className="fil-row">
                <label>Parte {i + 1}<input value={x.name} placeholder="Ex.: Parte branca" onChange={e => set('parts', d.parts.map((y, j) => j === i ? { ...y, name: e.target.value } : y))} /></label>
                {filaments.length > 0 && <label>Filamento (opcional)<select value={x.filament_id} onChange={e => set('parts', d.parts.map((y, j) => j === i ? { ...y, filament_id: e.target.value } : y))}>
                  <option value="">—</option>
                  {filaments.filter(f => f.active || f.id === x.filament_id).map(f => <option key={f.id} value={f.id}>{filamentName(f)}</option>)}
                </select></label>}
                <div className="row-actions">
                  <button type="button" className="btn btn-outline" title="Subir" disabled={i === 0} onClick={() => { const a = [...d.parts]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; set('parts', a) }}>↑</button>
                  <button type="button" className="btn btn-danger-outline" onClick={() => set('parts', d.parts.filter((_, j) => j !== i))}>Remover</button>
                </div>
              </div>))}
          </div>
          <button type="button" className="btn btn-outline" style={{ marginTop: 8 }} onClick={() => set('parts', [...d.parts, ...(d.parts.length === 0 ? [{ name: '', filament_id: '' }] : []), { name: '', filament_id: '' }])}>+ Parte</button>
        </fieldset>
        <fieldset className="panel">
          <legend>Frete (peça já embalada, opcional)</legend>
          <div className="form-grid">
            <label>Peso (g)<input inputMode="numeric" placeholder="Ex.: 150" value={d.ship.weight} onChange={e => set('ship', { ...d.ship, weight: e.target.value })} /></label>
            <label>Comprimento (cm)<input inputMode="decimal" value={d.ship.length} onChange={e => set('ship', { ...d.ship, length: e.target.value })} /></label>
            <label>Largura (cm)<input inputMode="decimal" value={d.ship.width} onChange={e => set('ship', { ...d.ship, width: e.target.value })} /></label>
            <label>Altura (cm)<input inputMode="decimal" value={d.ship.height} onChange={e => set('ship', { ...d.ship, height: e.target.value })} /></label>
          </div>
          <p className="muted small">Usado para calcular o frete no carrinho. Sem peso, uso os gramas da ficha de filamento + a embalagem; sem medidas, a caixa padrão de Configurações. Peças de até 300 g em caixa de até 24 x 16 x 4 cm podem ir pelo Mini Envios, o frete mais barato.</p>
        </fieldset>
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

/** "caneca-sao-paulo-estadio-v2.jpg" -> "Sao Paulo" (sugestão; o Brenner corrige o nome antes de salvar) */
function optionNameFromFile(file: string) {
  const base = file.replace(/\.[^.]+$/, '').replace(/[-_]v\d+$/i, '').split(/[-_ ]+/)
    .filter(w => !/^(caneca|copo|estadio|foto|img|v\d+)$/i.test(w))
  return base.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}
