import { compressImage } from './images'
import { IMAGE_BUCKET, friendlyError, supabase } from './supabase'

/** Depoimento aprovado, como a loja mostra (loja_depoimentos). */
export interface PublicReview {
  id: string; nome: string; nota: number; comentario: string | null; foto: string | null; data: string
  produto: string | null; slug: string | null
}

export type ReviewStatus = 'aguardando' | 'pendente' | 'aprovado' | 'oculto'
export interface Review {
  id: string; order_id: string; token: string; answer: 'recebido' | 'nao_recebeu' | 'problema' | null; answered_at: string | null
  rating: number | null; comment: string | null; display_name: string | null; photo_path: string | null; public_photo_path: string | null
  allow_publish: boolean; status: ReviewStatus; submitted_at: string | null; created_at: string
}
export const REVIEW_SELECT = 'id,order_id,token,answer,answered_at,rating,comment,display_name,photo_path,public_photo_path,allow_publish,status,submitted_at,created_at'
export const ANSWER_LABEL = { recebido: 'recebeu, tudo certo', nao_recebeu: 'ainda não recebeu', problema: 'teve um problema' } as const

/** Fotos dos clientes: bucket privado. A cópia para a loja só é feita na aprovação. */
const BUCKET = 'depoimentos'

export const reviewLink = (token: string) => `${window.location.origin}/depoimento/${token}`

/** Página do cliente: envia a foto e devolve o caminho dela. */
export async function uploadReviewPhoto(token: string, file: File): Promise<string> {
  let blob: Blob
  try { blob = await compressImage(file) } catch { throw new Error('Não consegui abrir essa foto. Escolha outra, em JPG ou PNG.') }
  const path = `${token}/${crypto.randomUUID()}.jpg`
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg' })
  if (error) throw new Error('Não consegui enviar a foto. Confira a internet e tente de novo.')
  return path
}

/** Links temporários (1h) das fotos para o Gestor. */
export async function reviewPhotoLinks(paths: string[]): Promise<Record<string, string>> {
  if (!paths.length) return {}
  const { data } = await supabase.storage.from(BUCKET).createSignedUrls(paths, 3600)
  return Object.fromEntries((data ?? []).filter(x => x.path && x.signedUrl).map(x => [x.path as string, x.signedUrl as string]))
}

async function setStatus(r: Review, status: ReviewStatus, photo: string | null) {
  const { error } = await supabase.from('reviews').update({ status, public_photo_path: photo, decided_at: new Date().toISOString() }).eq('id', r.id)
  if (error) throw new Error(friendlyError(error))
}

/** Publica na loja: copia a foto para o bucket público e aprova. */
export async function approveReview(r: Review): Promise<void> {
  let photo: string | null = null
  if (r.photo_path) {
    const file = await supabase.storage.from(BUCKET).download(r.photo_path)
    if (file.error) throw new Error('Não consegui ler a foto do cliente. Tente de novo.')
    photo = `depoimentos/${crypto.randomUUID()}.jpg`
    const up = await supabase.storage.from(IMAGE_BUCKET).upload(photo, file.data, { contentType: 'image/jpeg' })
    if (up.error) throw new Error(friendlyError(up.error))
  }
  try { await setStatus(r, 'aprovado', photo) }
  catch (e) { if (photo) await supabase.storage.from(IMAGE_BUCKET).remove([photo]); throw e }
}

/** Tira da loja (ou não publica) e apaga a cópia pública da foto. */
export async function hideReview(r: Review): Promise<void> {
  await setStatus(r, 'oculto', null)
  if (r.public_photo_path) await supabase.storage.from(IMAGE_BUCKET).remove([r.public_photo_path])
}

/** Link do depoimento de um pedido (cria se ainda não existir). */
export async function getOrCreateReview(orderId: string): Promise<Review> {
  const find = () => supabase.from('reviews').select(REVIEW_SELECT).eq('order_id', orderId).maybeSingle()
  const found = await find()
  if (found.error) throw new Error(friendlyError(found.error))
  if (found.data) return found.data as Review
  const created = await supabase.from('reviews').insert({ order_id: orderId })
  if (created.error && created.error.code !== '23505') throw new Error(friendlyError(created.error))
  const again = await find()
  if (again.error || !again.data) throw new Error('Não consegui criar o link. Tente de novo.')
  return again.data as Review
}
