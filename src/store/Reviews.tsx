import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { imageUrl, supabase } from '../lib/supabase'
import type { PublicReview } from '../lib/reviews'
import { Stars } from '../components/Stars'

/** Depoimentos aprovados (na página do produto, só de quem comprou aquele produto). Some quando não há. */
export default function Reviews({ productId }: { productId?: string }) {
  const [list, setList] = useState<PublicReview[]>([])
  useEffect(() => {
    let stop = false
    supabase.rpc('loja_depoimentos', { p_produto: productId ?? null })
      .then(({ data, error }) => { if (!stop) setList(error ? [] : (data as PublicReview[]) ?? []) })
    return () => { stop = true }
  }, [productId])

  if (!list.length) return null
  return (
    <section id="depoimentos" className="reviews">
      <span className="kicker">Depoimentos</span>
      <h2>{productId ? 'Quem comprou esta peça' : 'Quem comprou conta como foi'}</h2>
      <ul className="review-grid">
        {list.map(r => (
          <li key={r.id} className="review-card">
            {r.foto && <img src={imageUrl(r.foto)!} alt={`Foto enviada por ${r.nome}`} loading="lazy" />}
            <div className="review-body">
              <Stars value={r.nota} />
              {r.comentario && <p>{r.comentario}</p>}
              <div className="review-who"><strong>{r.nome}</strong><span className="review-badge">✓ Compra verificada</span></div>
              {!productId && r.produto && <small className="muted">{r.slug ? <Link to={`/produto/${r.slug}`}>{r.produto}</Link> : r.produto}</small>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
