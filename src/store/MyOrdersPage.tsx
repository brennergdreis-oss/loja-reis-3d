import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { money, waLink } from '../lib/format'
import { forgetOrder, myOrders, type MyOrder } from '../lib/myOrders'
import { useStoreSettings } from '../lib/useStoreSettings'
import { OrderTimeline, type Andamento } from './OrderTimeline'

/** Acompanhar pedido (número + telefone do pedido) e os pedidos feitos neste aparelho. */
export default function MyOrdersPage() {
  const s = useStoreSettings()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const [list, setList] = useState<MyOrder[]>(() => myOrders())
  const [num, setNum] = useState(() => (params.get('n') ?? '').replace(/\D/g, '').slice(0, 10))
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [found, setFound] = useState<Andamento | null>(null)
  const result = useRef<HTMLDivElement>(null)
  useEffect(() => { document.title = `Acompanhar pedido | ${s.store_name}` }, [s])
  useEffect(() => { if (found) result.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, [found])

  const digits = num.replace(/\D/g, '')
  const ask = waLink(s.whatsapp, digits ? `Olá! Quero saber como está o meu pedido nº ${digits}.` : 'Olá! Quero saber como está o meu pedido.')

  async function track(e: React.FormEvent) {
    e.preventDefault()
    setErr(null); setFound(null)
    if (!digits) return setErr('Informe o número do pedido.')
    if (phone.replace(/\D/g, '').length < 10) return setErr('Informe o telefone com DDD, o mesmo que você usou no pedido.')
    setBusy(true)
    const { data, error } = await supabase.rpc('loja_acompanhar', { p_numero: Number(digits), p_telefone: phone })
    setBusy(false)
    const r = (error ? { ok: false, error: 'Não consegui consultar agora. Tente de novo em instantes.' } : data) as Andamento
    if (!r.ok) return setErr(r.error ?? 'Pedido não encontrado.')
    setFound(r)
  }

  return (
    <section className="info-page">
      <header className="info-head">
        <span className="kicker">Acompanhe</span>
        <h1>Acompanhar pedido</h1>
        <p>Veja em que etapa está o seu pedido: recebido, em produção, pronto, saiu para entrega e entregue, com o código de rastreio.</p>
      </header>

      <div className="panel find-order">
        <h2>Consultar pelo número do pedido</h2>
        <p className="small">Use o número do pedido e o telefone que você informou ao fazer a compra.</p>
        <form className="find-order-form" onSubmit={track}>
          <label>Número do pedido
            <input inputMode="numeric" placeholder="Ex.: 12" value={num} maxLength={10} onChange={e => setNum(e.target.value)} required />
          </label>
          <label>Telefone com DDD
            <input type="tel" inputMode="tel" autoComplete="tel" placeholder="(31) 99999-9999" value={phone} maxLength={20} onChange={e => setPhone(e.target.value)} required />
          </label>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Consultando...' : 'Acompanhar'}</button>
        </form>
        {err && <p className="alert error small" role="alert">{err}</p>}
      </div>

      {found && (
        <div className="panel track-result" ref={result}>
          <h2>{found.cliente ? `${found.cliente}, este é o seu pedido nº ${found.pedido}` : `Pedido nº ${found.pedido}`}</h2>
          <p className="muted small">Feito em {new Date(found.criado).toLocaleDateString('pt-BR')} · {money(found.total)}
            {Number(found.saldo) > 0 ? <> · <strong>falta pagar {money(found.saldo)}</strong></> : ' · pago'}</p>
          <OrderTimeline a={found} />
          <ul className="checkout-items">
            {found.itens.map((i, n) => <li key={n}><span>{Number(i.quantidade)}x {i.nome}{i.detalhe && <span className="muted small"> · {i.detalhe}</span>}</span></li>)}
          </ul>
          {found.token && <Link className="btn btn-outline" to={`/pedido/${found.token}`}>{Number(found.saldo) > 0 ? 'Ver pedido e pagar' : 'Ver pedido completo'}</Link>}
        </div>
      )}

      <h2 className="my-orders-title">Pedidos feitos neste aparelho</h2>

      {list.length > 0 ? (
        <ul className="my-orders">
          {list.map(o => (
            <li key={o.token} className="card my-order">
              <button type="button" className="my-order-main" onClick={() => nav(`/pedido/${o.token}`)}>
                <span className="my-order-n">Pedido nº {o.pedido}</span>
                <span className="muted small">{o.criado ? new Date(o.criado).toLocaleDateString('pt-BR') : ''} · {money(o.total)}</span>
              </button>
              <div className="my-order-actions">
                <Link className="btn btn-primary" to={`/pedido/${o.token}`}>Ver pedido</Link>
                <button type="button" className="link" onClick={() => { forgetOrder(o.token); setList(myOrders()) }}>Tirar da lista</button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="panel empty-orders">
          <p><strong>Nenhum pedido feito neste aparelho ainda.</strong></p>
          <p className="muted small">Os pedidos feitos aqui no site aparecem nesta lista sozinhos. Se você comprou em outro celular ou pelo WhatsApp, consulte pelo número do pedido e telefone acima.</p>
          <Link className="btn btn-primary" to="/">Ver produtos</Link>
        </div>
      )}

      <div className="panel find-order">
        <h2>Não achou o seu pedido?</h2>
        <p className="small">Se o número e o telefone não funcionarem, chame a gente no WhatsApp. Respondemos com o andamento do pedido.</p>
        <a className="btn btn-whats" href={ask} target="_blank" rel="noopener">Perguntar no WhatsApp</a>
      </div>
    </section>
  )
}
