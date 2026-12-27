import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { ANSWER_LABEL, REVIEW_SELECT, getOrCreateReview, reviewLink, type Review } from '../lib/reviews'
import { sendPosVenda } from '../lib/whatsapp'
import { fmtDateTime } from '../lib/labels'
import { Stars } from '../components/Stars'
import { useToast } from '../components/Toast'

/** Pós-venda do pedido: pergunta ao cliente se chegou bem e link do depoimento. */
export function OrderReview({ orderId, reloadKey }: { orderId: string; reloadKey: string }) {
  const toast = useToast()
  const [review, setReview] = useState<Review | null>(null)
  const [sentAt, setSentAt] = useState<string | null>(null)
  const [marketplace, setMarketplace] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    const [r, n, o] = await Promise.all([
      supabase.from('reviews').select(REVIEW_SELECT).eq('order_id', orderId).maybeSingle(),
      supabase.from('wa_notifications').select('sent_at').eq('order_id', orderId).eq('kind', 'pos_venda').maybeSingle(),
      supabase.from('orders').select('marketplace_id').eq('id', orderId).single(),
    ])
    setReview(r.data as Review | null)
    setSentAt((n.data as { sent_at: string | null } | null)?.sent_at ?? null)
    setMarketplace(!!(o.data as { marketplace_id: string | null } | null)?.marketplace_id)
  }
  useEffect(() => { load() }, [orderId, reloadKey])

  async function ask() {
    if (!window.confirm('Enviar agora no WhatsApp a pergunta se o cliente recebeu e se veio tudo certo?')) return
    setBusy(true)
    try { await sendPosVenda(orderId); toast('Pós-venda enviado.') } catch (e) { toast((e as Error).message, 'error') }
    setBusy(false); load()
  }
  async function copy() {
    try {
      const r = await getOrCreateReview(orderId)
      setReview(r)
      try { await navigator.clipboard.writeText(reviewLink(r.token)); toast('Link do depoimento copiado.') } catch { toast(reviewLink(r.token)) }
    } catch (e) { toast((e as Error).message, 'error') }
  }

  if (marketplace !== false) return null
  return (
    <div className="panel">
      <h3>Pós-venda e depoimento</h3>
      {sentAt && <div className="kv"><span>Pergunta enviada</span>{fmtDateTime(sentAt)}</div>}
      {review?.answer && <div className="kv"><span>Cliente respondeu</span>{ANSWER_LABEL[review.answer]}</div>}
      {review?.submitted_at
        ? <div className="kv"><span>Depoimento</span><span><Stars value={review.rating ?? 0} /> <Link to="/gestor/depoimentos">ver depoimento</Link></span></div>
        : <>
          <p className="muted small">O cliente recebe a pergunta se o pedido chegou e veio certo. Se estiver tudo bem, o robô manda o link do depoimento.</p>
          <div className="row-actions wrap">
            <button className="btn btn-outline" disabled={busy} onClick={ask}>{busy ? 'Enviando...' : 'Enviar pós-venda agora'}</button>
            <button className="btn btn-outline" onClick={copy}>Copiar link do depoimento</button>
          </div></>}
    </div>
  )
}
