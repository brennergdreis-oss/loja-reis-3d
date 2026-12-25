import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { onlyDigits } from '../lib/format'
import { shipDays, shipLabel, shipPriceLabel, type ShipOption } from '../lib/cart'

/** CEP dentro de um endereço escrito ("Rua A, 10 · CEP 30000-000"). */
export const cepIn = (text: string | null | undefined) => onlyDigits(text?.match(/(?<!\d)\d{5}-?\d{3}(?!\d)/)?.[0])

/** Gestor: CEP, botão "Calcular frete" e as opções de entrega (mesma cotação da loja). */
export function ShipQuote({ cep, onCep, items, hide = [], onPick }: {
  cep: string
  /** sem onCep, o campo não aparece (o CEP já vem do endereço cadastrado) */
  onCep?: (v: string) => void
  /** produtos do catálogo; item personalizado não entra na cotação */
  items: { product_id: string; qty: number }[]
  /** ids de opções que a tela já oferece de outro jeito */
  hide?: string[]
  onPick: (o: ShipOption) => void
}) {
  const [quote, setQuote] = useState<{ sig: string; options: ShipOption[] } | null>(null)
  const [chosen, setChosen] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const digits = onlyDigits(cep)
  const valid = items.filter(i => i.product_id && i.qty > 0)
  // a cotação só vale para este CEP e estes produtos
  const sig = digits + '|' + valid.map(i => `${i.product_id}:${i.qty}`).join(',')
  const options = quote?.sig === sig ? quote.options : null

  function pick(o: ShipOption) { setChosen(o.id); onPick(o) }

  async function calc() {
    if (busy) return
    if (digits.length !== 8) return setError('Digite o CEP com 8 números para calcular o frete.')
    if (!valid.length) return setError('Escolha um produto do catálogo para calcular o frete.')
    setError(null); setBusy(true)
    const qty = new Map<string, number>()
    for (const i of valid) qty.set(i.product_id, (qty.get(i.product_id) ?? 0) + Math.ceil(i.qty))
    const { data, error } = await supabase.rpc('frete_cotar', { p_cep: digits, p_items: [...qty].map(([product_id, q]) => ({ product_id, qty: q })) })
    setBusy(false)
    const r = data as { ok: boolean; options?: ShipOption[]; error?: string } | null
    const list = (r?.options ?? []).filter(o => !hide.includes(o.id)).map(o => ({ ...o, price: Number(o.price) }))
    if (error || !r?.ok || !list.length) {
      setQuote(null)
      return setError(`${r?.error ?? 'Não consegui calcular o frete agora.'} Você pode digitar o valor do frete.`)
    }
    setQuote({ sig, options: list }); setChosen('')
  }

  return (
    <div className="ship-quote">
      <div className="cart-cep">
        {onCep && <label>CEP do cliente
          <input inputMode="numeric" maxLength={9} placeholder="00000-000" value={cep} onChange={e => onCep(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); calc() } }} /></label>}
        <button type="button" className="btn btn-primary" disabled={busy} onClick={calc}>{busy ? 'Calculando...' : 'Calcular frete'}</button>
      </div>
      {error && <div className="alert error small" role="alert">{error}</div>}
      {quote && !options && <div className="alert error small">O CEP ou os produtos mudaram. Calcule o frete de novo.</div>}
      {options && <>
        {!chosen && <p className="muted small">Escolha a entrega para somar no total:</p>}
        <div className="ship-options" role="radiogroup" aria-label="Opções de frete">
          {options.map(o => (
            <label key={o.id} className={`ship-option${chosen === o.id ? ' on' : ''}`}>
              <input type="radio" checked={chosen === o.id} onChange={() => pick(o)} />
              <span className="ship-name">{shipLabel(o)}{o.days != null && <span className="muted small">até {shipDays(o.days)}</span>}</span>
              <strong>{shipPriceLabel(o)}</strong>
            </label>))}
        </div>
      </>}
    </div>
  )
}
