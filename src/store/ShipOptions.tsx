import { fmtCep, shipDays, shipLabel, shipPriceLabel } from '../lib/cart'
import type { useShipping } from '../lib/useShipping'

/** Lista de opções de entrega cotadas (rádio), usada no carrinho e na finalização. */
export function ShipOptions({ s }: { s: ReturnType<typeof useShipping> }) {
  const q = s.validQuote
  if (!q) return null
  return (
    <fieldset className="ship-options">
      <legend className="muted small">Entrega para o CEP {fmtCep(q.cep)}</legend>
      {q.note && <p className="muted small">{q.note}</p>}
      {q.options.map((o, n) => (
        <label key={o.id} className={`ship-option${s.chosen === o.id ? ' on' : ''}`}>
          <input type="radio" name="frete" checked={s.chosen === o.id} onChange={() => s.setChosen(o.id)} />
          <span className="ship-name">{shipLabel(o)}
            {o.free ? <span className="tag tag-green">Frete grátis</span>
              : n === 0 && o.id !== 'retirada' && <span className="tag tag-green">Mais barato</span>}
            {o.days != null && <span className="muted small">Chega em até {shipDays(o.days)} (já com a produção)</span>}
            {o.a_combinar && <span className="muted small">O valor do motoboy a gente combina pelo WhatsApp e não entra no total.</span>}
          </span>
          <strong>{shipPriceLabel(o)}</strong>
        </label>
      ))}
    </fieldset>
  )
}
