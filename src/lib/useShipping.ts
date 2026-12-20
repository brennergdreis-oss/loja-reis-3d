import { useEffect, useState, type FormEvent } from 'react'
import { supabase } from './supabase'
import type { CartItem, FreeRules, ShipOption } from './cart'

const CEP_KEY = 'reis3d-cep'
const CHOSEN_KEY = 'reis3d-frete-escolha'
interface Quote { sig: string; cep: string; options: ShipOption[]; note: string | null }

const store = {
  get(k: string) { try { return localStorage.getItem(k) ?? '' } catch { return '' } },
  set(k: string, v: string) { try { localStorage.setItem(k, v) } catch { /* modo privado */ } },
}

/** Cálculo de frete (Melhor Envio) do carrinho, usado no carrinho e na finalização da compra. */
export function useShipping(items: CartItem[], opts: { autoQuote?: boolean } = {}) {
  const [freteOn, setFreteOn] = useState<boolean | null>(null)
  const [freeRules, setFreeRules] = useState<FreeRules | null>(null)
  const [cep, setCepRaw] = useState(() => store.get(CEP_KEY))
  const [quote, setQuote] = useState<Quote | null>(null)
  const [chosen, setChosenRaw] = useState<string | null>(() => store.get(CHOSEN_KEY) || null)
  const [quoting, setQuoting] = useState(false)
  const [quoteError, setQuoteError] = useState<string | null>(null)

  useEffect(() => {
    supabase.rpc('frete_status').then(({ data }) => {
      const d = data as (FreeRules & { enabled?: boolean }) | null
      setFreteOn(!!d?.enabled)
      if (d?.enabled) setFreeRules({ free_min: d.free_min, free_states: d.free_states ?? [], local_free_min: d.local_free_min, local_cep_from: d.local_cep_from, local_cep_to: d.local_cep_to })
    })
  }, [])

  // A cotação vale para estes produtos e quantidades; mudou o carrinho, calcula de novo.
  const qtyById = new Map<string, number>()
  for (const i of items) qtyById.set(i.product_id, (qtyById.get(i.product_id) ?? 0) + i.qty)
  const sig = [...qtyById].sort().map(([id, q]) => `${id}:${q}`).join(',')
  const validQuote = quote && quote.sig === sig ? quote : null
  const option = validQuote?.options.find(o => o.id === chosen) ?? null
  const ship = option && validQuote ? { ...option, cep: validQuote.cep } : null

  function setCep(v: string) { setCepRaw(v.replace(/[^\d-]/g, '')); setQuoteError(null) }
  function setChosen(id: string) { setChosenRaw(id); store.set(CHOSEN_KEY, id) }

  async function calcFrete(e?: FormEvent, cepArg?: string) {
    e?.preventDefault()
    const digits = (cepArg ?? cep).replace(/\D/g, '')
    if (digits.length !== 8) { setQuoteError('Digite os 8 números do CEP.'); return }
    if (!sig) return
    setQuoting(true); setQuoteError(null)
    store.set(CEP_KEY, digits)
    const req = [...qtyById].map(([product_id, qty]) => ({ product_id, qty }))
    const { data, error } = await supabase.rpc('frete_cotar', { p_cep: digits, p_items: req })
    setQuoting(false)
    const r = data as { ok: boolean; cep?: string; options?: ShipOption[]; error?: string } | null
    if (error || !r) { setQuote(null); setQuoteError('Não consegui calcular o frete agora. Tente de novo.'); return }
    if (!r.ok || !r.options?.length) { setQuote(null); setQuoteError(r.error ?? 'Não encontrei opções de entrega para esse CEP.'); return }
    const options = r.options.map(o => ({ ...o, price: Number(o.price) }))
    setQuote({ sig, cep: r.cep ?? digits, options, note: r.error ?? null })
    // mantém a escolha anterior se ela ainda existe; senão, a mais barata
    const keep = options.find(o => o.id === (chosen ?? store.get(CHOSEN_KEY)))
    setChosen(keep ? keep.id : options[0].id)
  }

  // Na finalização, já cota com o CEP salvo
  const auto = opts.autoQuote && freteOn
  useEffect(() => {
    if (auto && !validQuote && !quoting && cep.replace(/\D/g, '').length === 8) calcFrete()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, sig])

  return { freteOn, freeRules, cep, setCep, quote, validQuote, chosen, setChosen, ship, quoting, quoteError, calcFrete }
}
