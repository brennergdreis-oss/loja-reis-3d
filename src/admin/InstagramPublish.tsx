import { useState } from 'react'
import type { Product } from '../lib/types'
import { money } from '../lib/format'
import { igCall } from '../lib/instagram'
import { ProductImage } from '../components/ProductImage'
import { useToast } from '../components/Toast'

export default function InstagramPublish({ product, onClose }: { product: Product; onClose: () => void }) {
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
