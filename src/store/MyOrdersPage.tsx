import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { money, waLink } from '../lib/format'
import { forgetOrder, myOrders, type MyOrder } from '../lib/myOrders'
import { useStoreSettings } from '../lib/useStoreSettings'

/** Minhas encomendas: pedidos feitos neste aparelho + ajuda para achar um pedido pelo número. */
export default function MyOrdersPage() {
  const s = useStoreSettings()
  const nav = useNavigate()
  const [list, setList] = useState<MyOrder[]>(() => myOrders())
  const [num, setNum] = useState('')
  useEffect(() => { document.title = `Minhas encomendas | ${s.store_name}` }, [s])

  const digits = num.replace(/\D/g, '')
  const ask = waLink(s.whatsapp, digits ? `Olá! Quero saber como está o meu pedido nº ${digits}.` : 'Olá! Quero saber como está o meu pedido.')

  return (
    <section className="info-page">
      <header className="info-head">
        <span className="kicker">Acompanhe</span>
        <h1>Minhas encomendas</h1>
        <p>Veja o pagamento e o andamento de cada pedido: recebido, em produção, pronto e entregue.</p>
      </header>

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
          <p className="muted small">Os pedidos feitos aqui no site aparecem nesta lista sozinhos. Se você comprou em outro celular ou pelo WhatsApp, use o link que enviamos ou fale com a gente abaixo.</p>
          <Link className="btn btn-primary" to="/">Ver produtos</Link>
        </div>
      )}

      <div className="panel find-order">
        <h2>Não achou o seu pedido?</h2>
        <p className="small">Informe o número do pedido e chame a gente no WhatsApp. Respondemos com o andamento e o link do pedido.</p>
        <form className="find-order-form" onSubmit={e => { e.preventDefault(); window.open(ask, '_blank', 'noopener') }}>
          <label>Número do pedido
            <input inputMode="numeric" placeholder="Ex.: 12" value={num} maxLength={10} onChange={e => setNum(e.target.value)} />
          </label>
          <button className="btn btn-whats">Perguntar no WhatsApp</button>
        </form>
      </div>
    </section>
  )
}
