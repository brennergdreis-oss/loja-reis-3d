import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const supabaseConfigured = Boolean(url && key)

export const supabase: SupabaseClient = createClient(
  url || 'http://localhost:54321',
  key || 'missing-key',
  { auth: { persistSession: true, autoRefreshToken: true } },
)

export const IMAGE_BUCKET = 'product-images'

export function imageUrl(path: string | null | undefined): string | null {
  if (!path) return null
  return supabase.storage.from(IMAGE_BUCKET).getPublicUrl(path).data.publicUrl
}

/** Traduz erros comuns do Postgres/Supabase para mensagens claras. */
export function friendlyError(err: unknown): string {
  const e = err as { message?: string; code?: string } | null
  const msg = e?.message ?? String(err)
  if (e?.code === '23505' || msg.includes('duplicate key')) {
    if (msg.includes('products_name_uq')) return 'Já existe um produto com esse nome.'
    if (msg.includes('categories_name_uq')) return 'Já existe uma categoria com esse nome.'
    if (msg.includes('customers_whatsapp_uq')) return 'Já existe um cliente com esse WhatsApp.'
    if (msg.includes('suppliers_name_uq')) return 'Já existe um fornecedor com esse nome.'
    return 'Registro duplicado.'
  }
  if (e?.code === '23503') return 'Este registro está em uso por outros dados e não pode ser removido.'
  if (msg.includes('row-level security') || e?.code === '42501') {
    const detail = msg && !msg.includes('Acesso negado') ? ` (${msg})` : ''
    return `Sem permissão. Entre novamente como administrador.${detail}`
  }
  if (msg.includes('Failed to fetch')) return 'Sem conexão com o servidor. Verifique sua internet.'
  if (msg.includes('Invalid login credentials')) return 'E-mail ou senha incorretos.'
  return msg
}
