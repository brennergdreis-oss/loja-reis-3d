// Feed de produtos para o catálogo do Instagram/Facebook (Gerenciador de Comércio da Meta).
// URL pública: https://reis3d.com.br/catalogo-meta.csv  — a Meta busca este link periodicamente.
interface Env { SUPABASE_URL?: string; SUPABASE_KEY?: string }

const DEFAULT_URL = 'https://oaiziymxtlywkrgchjku.supabase.co'
const DEFAULT_KEY = 'sb_publishable_flP93fs5k2rSgTn3eeSplQ_4kqFOUtK' // chave pública (RLS protege os dados)

interface Product {
  id: string; name: string; slug: string; description: string | null; price: number
  available: boolean; image_path: string | null; category_id: string | null
}

const cell = (v: unknown) => {
  const s = String(v ?? '').replace(/\r?\n/g, ' ').trim()
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) => {
  const base = env.SUPABASE_URL || DEFAULT_URL
  const key = env.SUPABASE_KEY || DEFAULT_KEY
  const headers = { apikey: key, Authorization: `Bearer ${key}` }
  const [pr, cr] = await Promise.all([
    fetch(`${base}/rest/v1/products?select=id,name,slug,description,price,available,image_path,category_id&published=eq.true&order=name`, { headers }),
    fetch(`${base}/rest/v1/categories?select=id,name`, { headers }),
  ])
  if (!pr.ok || !cr.ok) return new Response('Erro ao carregar produtos', { status: 502 })
  const products = (await pr.json()) as Product[]
  const cats = new Map(((await cr.json()) as { id: string; name: string }[]).map(c => [c.id, c.name]))
  const site = new URL(request.url).origin
  const rows = [['id', 'title', 'description', 'availability', 'condition', 'price', 'link', 'image_link', 'brand', 'product_type']]
  for (const p of products) {
    if (!p.image_path) continue // a Meta exige foto
    rows.push([
      p.id, p.name.slice(0, 150), (p.description || p.name).slice(0, 5000),
      p.available ? 'in stock' : 'available for order', 'new',
      `${Number(p.price).toFixed(2)} BRL`, `${site}/produto/${p.slug}`,
      `${base}/storage/v1/object/public/product-images/${p.image_path}`,
      'Reis Impressão 3D', cats.get(p.category_id ?? '') ?? '',
    ])
  }
  return new Response(rows.map(r => r.map(cell).join(',')).join('\n') + '\n', {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'public, max-age=900' },
  })
}
