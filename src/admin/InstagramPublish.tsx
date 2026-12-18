import { useEffect, useState } from 'react'
import type { Product } from '../lib/types'
import { money } from '../lib/format'
import { igCall } from '../lib/instagram'
import { supabase, IMAGE_BUCKET, imageUrl } from '../lib/supabase'
import { renderStory } from '../lib/storyImage'
import { useStoreSettings } from '../lib/useStoreSettings'
import { ProductImage } from '../components/ProductImage'
import { useToast } from '../components/Toast'

export default function InstagramPublish({ product, mode = 'feed', onClose }: { product: Product; mode?: 'feed' | 'story'; onClose: () => void }) {
  if (mode === 'story') return <StoryPublish product={product} onClose={onClose} />
  return <FeedPublish product={product} onClose={onClose} />
}

function FeedPublish({ product, onClose }: { product: Product; onClose: () => void }) {
  const toast = useToast()
  const site = location.origin.includes('localhost') || location.origin.includes('127.0.0.1') ? 'https://reis3d.com.br' : location.origin
  const [caption, setCaption] = useState(
    `${product.name}\n\n${product.description ? product.description + '\n\n' : ''}💰 ${money(product.price)}\n` +
    `🛒 Peça pelo WhatsApp ou veja na loja: ${site.replace('https://', '')}/produto/${product.slug}\n\n#impressao3d #3dprinting #reisimpressao3d #feitoemimpressao3d`)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)

  async function publish() {
    if (!confirm('Publicar este post no Instagram agora? Ele ficará visível para seus seguidores.')) return
    setBusy(true)
    try {
      const r = await igCall<{ permalink: string | null }>('publish', { product_id: product.id, caption })
      setDone(r.permalink ?? 'ok'); toast('Publicado no Instagram!')
    } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(false) }
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="modal">
        <h2>Publicar no Instagram</h2>
        <div className="photo-field"><ProductImage path={product.image_path} alt="" className="photo-preview" />
          <div className="muted small">A foto do produto vai para o feed do Instagram com a legenda abaixo.</div></div>
        {!product.image_path && <div className="alert error">Adicione uma foto ao produto antes de publicar.</div>}
        <label>Legenda ({caption.length}/2200)<textarea rows={9} maxLength={2200} value={caption} onChange={e => setCaption(e.target.value)} /></label>
        {done && <div className="panel highlight">Publicado! {done.startsWith('https://') && <a className="link" href={done} target="_blank" rel="noopener">Ver no Instagram</a>}</div>}
        <div className="modal-actions">
          <button className="btn btn-outline" onClick={onClose} disabled={busy}>{done ? 'Fechar' : 'Cancelar'}</button>
          {!done && <button className="btn btn-primary" disabled={busy || !product.image_path} onClick={publish}>{busy ? 'Publicando...' : 'Publicar agora'}</button>}
        </div>
      </div>
    </div>
  )
}

function StoryPublish({ product, onClose }: { product: Product; onClose: () => void }) {
  const toast = useToast()
  const settings = useStoreSettings()
  const site = location.origin.includes('localhost') || location.origin.includes('127.0.0.1') || location.origin.includes('pages.dev')
    ? 'reis3d.com.br' : location.host.replace(/^www\./, '')
  const [showText, setShowText] = useState(false)
  const [blob, setBlob] = useState<Blob | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    const url = imageUrl(product.image_path)
    if (!url) return
    let cancelled = false
    setError(null)
    renderStory({ imageUrl: url, name: product.name, price: product.price, showText, site,
      whatsapp: settings.whatsapp, instagram: settings.instagram })
      .then(b => { if (!cancelled) { setBlob(b); setPreview(URL.createObjectURL(b)) } })
      .catch(e => { if (!cancelled) setError((e as Error).message) })
    return () => { cancelled = true }
  }, [product, showText, site, settings.whatsapp, settings.instagram])

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  async function publish() {
    if (!blob) return
    if (!confirm('Publicar este Story no Instagram agora? Ele ficará visível para seus seguidores por 24 horas.')) return
    setBusy(true)
    const path = `stories/${crypto.randomUUID()}.jpg`
    try {
      const up = await supabase.storage.from(IMAGE_BUCKET).upload(path, blob, { contentType: 'image/jpeg' })
      if (up.error) throw up.error
      await igCall('publish', { product_id: product.id, kind: 'story', image_path: path })
      setDone(true); toast('Story publicado no Instagram!')
    } catch (e) { toast((e as Error).message, 'error') } finally {
      // o Instagram já copiou a imagem; não precisa guardar
      await supabase.storage.from(IMAGE_BUCKET).remove([path])
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="modal">
        <h2>Publicar Story no Instagram</h2>
        {!product.image_path && <div className="alert error">Adicione uma foto ao produto antes de publicar.</div>}
        {error && <div className="alert error">{error}</div>}
        <div className="story-preview">
          {preview ? <img src={preview} alt="Prévia do Story" /> : !error && product.image_path && <div className="muted small">Montando o Story...</div>}
        </div>
        <label className="check"><input type="checkbox" checked={showText} onChange={e => setShowText(e.target.checked)} /> Escrever nome e preço embaixo da foto (útil quando a foto não é uma arte com o preço)</label>
        <div className="muted small">O Story fica 24 horas no perfil. O Instagram não permite adicionar figurinha de link por aqui; o endereço da loja e o WhatsApp vão escritos na imagem.</div>
        {done && <div className="panel highlight">Story publicado! Confira no perfil @{settings.instagram}.</div>}
        <div className="modal-actions">
          <button className="btn btn-outline" onClick={onClose} disabled={busy}>{done ? 'Fechar' : 'Cancelar'}</button>
          {!done && <button className="btn btn-primary" disabled={busy || !blob} onClick={publish}>{busy ? 'Publicando...' : 'Publicar Story'}</button>}
        </div>
      </div>
    </div>
  )
}
