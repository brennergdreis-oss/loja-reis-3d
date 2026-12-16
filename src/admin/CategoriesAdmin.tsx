import { useEffect, useState, type FormEvent } from 'react'
import { supabase, friendlyError } from '../lib/supabase'
import type { Category } from '../lib/types'
import { useToast } from '../components/Toast'

export default function CategoriesAdmin() {
  const toast = useToast()
  const [cats, setCats] = useState<Category[] | null>(null)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  async function load() {
    const [c, p] = await Promise.all([
      supabase.from('categories').select('*').order('sort_order').order('name'),
      supabase.from('products').select('category_id'),
    ])
    if (c.error) { toast(friendlyError(c.error), 'error'); setCats([]); return }
    setCats(c.data as Category[])
    const m: Record<string, number> = {}
    for (const r of (p.data ?? []) as { category_id: string | null }[]) if (r.category_id) m[r.category_id] = (m[r.category_id] ?? 0) + 1
    setCounts(m)
  }
  useEffect(() => { load() }, [])

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    const { error } = await supabase.from('categories').insert({ name: name.trim(), sort_order: (cats?.length ?? 0) })
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    setName(''); toast('Categoria criada.'); load()
  }

  async function rename(c: Category) {
    const n = prompt('Novo nome da categoria:', c.name)?.trim()
    if (!n || n === c.name) return
    const { error } = await supabase.from('categories').update({ name: n }).eq('id', c.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Categoria renomeada.'); load()
  }

  async function move(i: number, dir: -1 | 1) {
    if (!cats) return
    const j = i + dir
    if (j < 0 || j >= cats.length) return
    const reordered = [...cats]; [reordered[i], reordered[j]] = [reordered[j], reordered[i]]
    setCats(reordered)
    const results = await Promise.all(reordered.map((c, idx) => supabase.from('categories').update({ sort_order: idx }).eq('id', c.id)))
    const err = results.find(r => r.error)?.error
    if (err) { toast(friendlyError(err), 'error'); load() }
  }

  async function remove(c: Category) {
    const n = counts[c.id] ?? 0
    const msg = n ? `Excluir "${c.name}"? ${n} produto(s) ficarão sem categoria (não serão apagados).` : `Excluir a categoria "${c.name}"?`
    if (!confirm(msg)) return
    const { error } = await supabase.from('categories').delete().eq('id', c.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Categoria excluída.'); load()
  }

  return (
    <section>
      <div className="page-head"><h1>Categorias</h1></div>
      <form className="inline-form" onSubmit={add}>
        <input placeholder="Nova categoria (ex.: Decoração)" value={name} onChange={e => setName(e.target.value)} />
        <button className="btn btn-primary" disabled={busy || !name.trim()}>Adicionar</button>
      </form>
      {cats && cats.length === 0 && <p className="empty">Nenhuma categoria ainda.</p>}
      <div className="admin-list">
        {cats?.map((c, i) => (
          <div key={c.id} className="admin-row">
            <div className="order-btns">
              <button className="icon-btn" aria-label="Subir" disabled={i === 0} onClick={() => move(i, -1)}>▲</button>
              <button className="icon-btn" aria-label="Descer" disabled={i === cats.length - 1} onClick={() => move(i, 1)}>▼</button>
            </div>
            <div className="grow"><strong>{c.name}</strong><div className="muted small">{counts[c.id] ?? 0} produto(s)</div></div>
            <div className="row-actions">
              <button className="btn btn-outline" onClick={() => rename(c)}>Renomear</button>
              <button className="btn btn-danger-outline" onClick={() => remove(c)}>Excluir</button>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
