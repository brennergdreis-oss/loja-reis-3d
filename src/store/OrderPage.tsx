import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import QRCode from 'qrcode'
import { supabase } from '../lib/supabase'
import { formatPhone, money, waLink } from '../lib/format'
import { pixPayload } from '../lib/pix'
import { useStoreSettings } from '../lib/useStoreSettings'
import { trackPurchase } from '../lib/metaPixel'
import { rememberOrder } from '../lib/myOrders'
import { OrderTimeline, type Andamento } from './OrderTimeline'

interface Pedido {
  ok: boolean; error?: string
  pedido: number; criado: string; status: string; entrega_status: string; entrega: string | null
  itens: { nome: string; detalhe: string | null; quantidade: number; preco: number; subtotal: number }[]
  frete: number; desconto: number; total: number; pago: number; saldo: number
  pagamento: 'mercadopago' | 'pix'; link: string | null; mp_status: string | null; mp_status_detail: string | null
  pix: { key: string; holder: string; bank: string; city: string } | null
}

/** Página do pedido feito no site: pagamento (Mercado Pago ou PIX) e andamento. */
export default function OrderPage() {
  const { token } = useParams()
  const s = useStoreSettings()
  const [p, setP] = useState<Pedido | null>(null)
  const [qr, setQr] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [track, setTrack] = useState<Andamento | null>(null)

  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    let paid = false
    async function load() {
      clearTimeout(timer)
      const [{ data, error }, t] = await Promise.all([
        supabase.rpc('loja_pedido', { p_token: token }),
        supabase.rpc('loja_pedido_andamento', { p_token: token }),
      ])
      if (stop) return
      setTrack(!t.error && (t.data as Andamento)?.ok ? t.data as Andamento : null)
      const r = (error ? { ok: false, error: 'Não consegui abrir o pedido agora. Atualize a página.' } : data) as Pedido
      setP(r)
      if (r.ok && token) rememberOrder({ token, pedido: r.pedido, criado: r.criado, total: Number(r.total) })
      paid = r.ok && Number(r.saldo) <= 0
      if (paid && token) trackPurchase(token, r.pedido, Number(r.total))
      // enquanto falta pagar, confere de novo (o Mercado Pago avisa em segundos)
      if (r.ok && !paid) timer = setTimeout(load, r.pagamento === 'mercadopago' ? 5000 : 20000)
    }
    // o cliente voltou da aba do pagamento: confere na hora
    const onBack = () => { if (document.visibilityState === 'visible' && !paid) load() }
    document.addEventListener('visibilitychange', onBack)
    window.addEventListener('focus', onBack)
    load()
    return () => { stop = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onBack); window.removeEventListener('focus', onBack) }
  }, [token])

  const pix = p?.ok && p.pix && Number(p.saldo) > 0
    ? pixPayload({ key: p.pix.key, name: p.pix.holder, city: p.pix.city, amount: Number(p.saldo), txid: `PEDIDO${p.pedido}` })
    : null
  useEffect(() => {
    if (!pix) { setQr(null); return }
    QRCode.toDataURL(pix, { margin: 1, width: 260 }).then(setQr).catch(() => setQr(null))
  }, [pix])
  useEffect(() => { document.title = p?.ok ? `Pedido nº ${p.pedido} | ${s.store_name}` : s.store_name }, [p, s])

  if (!p) return <p className="muted">Carregando o pedido...</p>
  if (!p.ok) {
    return (
      <div className="empty">
        <h1>Pedido não encontrado</h1>
        <p>{p.error}</p>
        <Link to="/" className="btn btn-primary">Ver catálogo</Link>
      </div>
    )
  }

  const paid = Number(p.saldo) <= 0
  const rejected = !paid && p.mp_status && ['rejected', 'cancelled'].includes(p.mp_status)
  const processing = !paid && p.mp_status && ['pending', 'in_process', 'authorized'].includes(p.mp_status)
  const help = waLink(s.whatsapp, `Olá! Tenho uma dúvida sobre o meu pedido nº ${p.pedido}`)

  async function copy() {
    if (!pix) return
    try { await navigator.clipboard.writeText(pix); setCopied(true); setTimeout(() => setCopied(false), 3000) } catch { /* sem permissão */ }
  }

  return (
    <section className="cart-page order-page">
      <h1>Pedido nº {p.pedido}</h1>

      {paid ? (
        <div className="panel order-ok">
          <h2>✅ Pagamento confirmado</h2>
          <p>Obrigado pela compra! Já vamos preparar o seu pedido e avisamos pelo WhatsApp a cada etapa.</p>
        </div>
      ) : p.pagamento === 'mercadopago' ? (
        <div className="panel highlight">
          <h2>{processing ? 'Pagamento em análise' : 'Falta pagar'} {money(p.saldo)}</h2>
          {rejected && <p className="alert error small">O pagamento não foi aprovado. Tente de novo com outro cartão ou pague por PIX.</p>}
          {processing
            ? <p>O Mercado Pago está confirmando o pagamento. Esta página atualiza sozinha.</p>
            : <p>Pedido registrado! Clique em "Pagar agora": o Mercado Pago abre em outra aba, com PIX, cartão (até 12x) ou boleto.
                Depois de pagar, <strong>volte para esta página</strong>: a confirmação aparece aqui sozinha em alguns segundos.</p>}
          {p.link
            ? <a className="btn btn-primary btn-lg" href={p.link} target="_blank" rel="noopener">{rejected ? 'Tentar pagar de novo' : 'Pagar agora'}</a>
            : <p className="alert warn small">O link de pagamento ainda está sendo gerado. Espere alguns segundos ou fale com a gente pelo WhatsApp.</p>}
        </div>
      ) : (
        <div className="panel highlight">
          <h2>Pague {money(p.saldo)} com PIX</h2>
          <p>Abra o app do seu banco, escolha pagar com PIX e leia o QR Code ou use o copia e cola.</p>
          {qr && <img className="pix-qr" src={qr} alt="QR Code do PIX" width={260} height={260} />}
          {pix && (
            <div className="pix-copy">
              <input readOnly value={pix} aria-label="PIX copia e cola" onFocus={e => e.currentTarget.select()} />
              <button type="button" className="btn btn-primary" onClick={copy}>{copied ? 'Copiado!' : 'Copiar código PIX'}</button>
            </div>
          )}
          {p.pix && <p className="muted small">Recebedor: {p.pix.holder} ({p.pix.bank}).</p>}
          <p className="small">Depois de pagar, mande o comprovante no <a href={help} target="_blank" rel="noopener">nosso WhatsApp</a>. Conferimos e confirmamos o pedido.</p>
        </div>
      )}

      {paid && track && (
        <div className="panel">
          <h3>Andamento</h3>
          <OrderTimeline a={track} />
        </div>
      )}

      <div className="panel">
        <h3>Itens</h3>
        <ul className="checkout-items">
          {p.itens.map((i, n) => (
            <li key={n}><span>{i.quantidade}x {i.nome}{i.detalhe && <span className="muted small"> · {i.detalhe}</span>}</span><strong>{money(i.subtotal)}</strong></li>
          ))}
        </ul>
        {Number(p.frete) > 0 && <div className="cart-total-row"><span>Entrega</span><strong>{money(p.frete)}</strong></div>}
        {Number(p.desconto) > 0 && <div className="cart-total-row"><span>Desconto</span><strong>− {money(p.desconto)}</strong></div>}
        <div className="cart-total-row"><span>Total</span><strong className="price big">{money(p.total)}</strong></div>
        {p.entrega && <p className="muted small">Entrega: {p.entrega}</p>}
      </div>

      <div className="panel order-help">
        <h3>Dúvidas sobre o pedido nº {p.pedido}?</h3>
        <p className="small">Chame a gente no WhatsApp <strong>{formatPhone(s.whatsapp)}</strong>. É só clicar abaixo que a mensagem já vai com o número do seu pedido.</p>
        <a className="btn btn-whats" href={help} target="_blank" rel="noopener">Chamar no WhatsApp {formatPhone(s.whatsapp)}</a>
      </div>
      <p className="muted small">Este pedido fica salvo neste aparelho. Em outro lugar, acompanhe em <Link to={`/acompanhar?n=${p.pedido}`}>Acompanhar pedido</Link> com o número {p.pedido} e o seu telefone.</p>
      <Link to="/" className="btn btn-outline">Continuar comprando</Link>
    </section>
  )
}
