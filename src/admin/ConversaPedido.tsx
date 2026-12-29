import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { Customer, OrderItem, OrderStatus, Product } from '../lib/types'
import { money, onlyDigits, parseNumber, waLink } from '../lib/format'
import { fmtCep, shipDays, shipLabel, shipPriceLabel, type ShipOption } from '../lib/cart'
import { DELIVERY_METHOD, STATUS } from '../lib/labels'
import { waCall, type WaConversation } from '../lib/whatsapp'
import { useToast } from '../components/Toast'

export interface ConvOrder { id: string; number: number; total: number; paid: number; status: OrderStatus; bot: boolean }

/** product_id: id do catálogo, 'avulso' (item personalizado) ou '' (ainda não escolhido) */
interface Line { key: number; product_id: string; name: string; option: string; option2: string; note: string; qty: string; price: string }
type Delivery = 'envio' | 'motoboy' | 'retirada' | 'a_combinar'
type Pay = 'link' | 'pix' | 'combinar'
interface Charge { number: number; text: string; code: string | null }

const DELIVERY: Record<Delivery, string> = {
  envio: 'Correios / transportadora', motoboy: 'Motoboy', retirada: 'Retirada', a_combinar: 'Frete a combinar',
}
const PAY: Record<Pay, [string, string]> = {
  link: ['Link de pagamento', 'Cartão, PIX ou boleto pelo Mercado Pago.'],
  pix: ['PIX copia e cola', 'O código vai pronto para o cliente colar no banco.'],
  combinar: ['Receber por fora / combinar', 'Só registra o pedido, sem cobrança.'],
}
const EMPTY_ADDR = { cep: '', rua: '', numero: '', complemento: '', bairro: '', cidade: '', uf: '' }
let lineKey = 0
const newLine = (): Line => ({ key: ++lineKey, product_id: '', name: '', option: '', option2: '', note: '', qty: '1', price: '' })
const round = (n: number) => Math.round(n * 100) / 100
const brNumber = (n: number | string) => String(n).replace('.', ',')

/** DDD + 8 últimos números: o WhatsApp às vezes omite o 9 do celular. */
function phoneKey(v: string | null | undefined) {
  let d = onlyDigits(v)
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2)
  return d.length >= 10 ? d.slice(0, 2) + d.slice(-8) : null
}

/** Aba "Pedido" da conversa: monta o pedido, cadastra o cliente e envia a cobrança. */
export function ConversaPedido({ conv, open, orders, onChanged }: {
  conv: WaConversation; open: boolean; orders: ConvOrder[]; onChanged: () => Promise<void>
}) {
  const toast = useToast()
  const [products, setProducts] = useState<Product[]>([])
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [name, setName] = useState('')
  const [lines, setLines] = useState<Line[]>([newLine()])
  const [delivery, setDelivery] = useState<Delivery>('envio')
  const [useSaved, setUseSaved] = useState(false) // usar o endereço que já está no cadastro
  const [addr, setAddr] = useState(EMPTY_ADDR)
  const [quote, setQuote] = useState<{ sig: string; options: ShipOption[] } | null>(null)
  const [shipId, setShipId] = useState('')
  const [quoting, setQuoting] = useState(false)
  const [shipping, setShipping] = useState('')
  const [discount, setDiscount] = useState('')
  const [notes, setNotes] = useState('')
  const [pay, setPay] = useState<Pay>('link')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [charge, setCharge] = useState<Charge | null>(null) // cobrança pronta, esperando você enviar
  const filledCep = useRef('')

  useEffect(() => {
    supabase.from('products').select('*').order('published', { ascending: false }).order('name').then(({ data, error }) => {
      if (error) toast(friendlyError(error), 'error'); else setProducts(data as Product[])
    })
  }, [])

  // Cliente ligado à conversa ou, se não houver, o cadastro com o mesmo telefone
  useEffect(() => {
    let stale = false
    supabase.from('customers').select('*').order('created_at').then(({ data, error }) => {
      if (stale) return
      if (error) return toast(friendlyError(error), 'error')
      const list = data as Customer[], key = phoneKey(conv.wa_id)
      const found = list.find(c => c.id === conv.customer_id)
        ?? (conv.customer_id || !key ? undefined : list.find(c => phoneKey(c.whatsapp) === key || phoneKey(c.phone) === key))
      setCustomer(found ?? null)
      if (found) { setName(n => n || found.name); setUseSaved(!!found.address) }
    })
    return () => { stale = true }
  }, [conv.id, conv.customer_id])

  // Rua, bairro e cidade pelo CEP (ViaCEP). Se falhar, é só digitar.
  useEffect(() => {
    const d = onlyDigits(addr.cep)
    if (d.length !== 8 || filledCep.current === d) return
    filledCep.current = d
    fetch(`https://viacep.com.br/ws/${d}/json/`).then(r => r.json()).then((v: { erro?: boolean; logradouro?: string; bairro?: string; localidade?: string; uf?: string }) => {
      if (v.erro || filledCep.current !== d) return
      setAddr(a => ({ ...a, rua: v.logradouro || a.rua, bairro: v.bairro || a.bairro, cidade: v.localidade || a.cidade, uf: v.uf || a.uf }))
    }).catch(() => { /* sem preenchimento automático */ })
  }, [addr.cep])

  const productOf = (l: Line) => products.find(p => p.id === l.product_id)
  const setLine = (key: number, patch: Partial<Line>) => setLines(ls => ls.map(l => l.key === key ? { ...l, ...patch } : l))
  const setA = (k: keyof typeof EMPTY_ADDR) => (e: { target: { value: string } }) => setAddr({ ...addr, [k]: e.target.value })

  const itemsTotal = round(lines.reduce((s, l) => s + round((parseNumber(l.qty) || 0) * (parseNumber(l.price) || 0)), 0))
  const charged = delivery === 'envio' || delivery === 'motoboy' // retirada e "a combinar" não cobram frete agora
  const ship = charged ? parseNumber(shipping) : 0
  const disc = parseNumber(discount)
  const total = round(itemsTotal - (disc || 0) + (ship || 0))

  const savedAddress = useSaved && customer?.address ? customer.address : null
  const cep = savedAddress ? onlyDigits(savedAddress.match(/\d{5}-?\d{3}(?!\d)/)?.[0]) : onlyDigits(addr.cep)
  // A cotação só vale para este CEP e estas peças
  const quotable = lines.filter(l => productOf(l) && parseNumber(l.qty) > 0)
  const sig = cep + '|' + quotable.map(l => `${l.product_id}:${l.qty}`).join(',')
  const options = quote?.sig === sig ? quote.options : null
  const chosen = options?.find(o => o.id === shipId) ?? null

  async function calcFrete() {
    if (cep.length !== 8) return setError('Digite o CEP com 8 números para calcular o frete.')
    if (!quotable.length) return setError('Escolha um produto do catálogo para calcular o frete.')
    setError(null); setQuoting(true)
    const qty = new Map<string, number>()
    for (const l of quotable) qty.set(l.product_id, (qty.get(l.product_id) ?? 0) + Math.ceil(parseNumber(l.qty)))
    const { data, error } = await supabase.rpc('frete_cotar', { p_cep: cep, p_items: [...qty].map(([product_id, q]) => ({ product_id, qty: q })) })
    setQuoting(false)
    const r = data as { ok: boolean; options?: ShipOption[]; error?: string } | null
    // motoboy e retirada têm escolha própria
    const list = (r?.options ?? []).filter(o => !['retirada', 'motoboy', 'motoboy_a_combinar'].includes(o.id)).map(o => ({ ...o, price: Number(o.price) }))
    if (error || !r?.ok || !list.length) {
      setQuote(null)
      return setError(`${r?.error ?? 'Não consegui calcular o frete agora.'} Você pode digitar o valor do frete.`)
    }
    setQuote({ sig, options: list }); pickShip(list[0])
  }
  function pickShip(o: ShipOption) { setShipId(o.id); setShipping(brNumber(o.price.toFixed(2))) }

  function reset() {
    setLines([newLine()]); setDiscount(''); setShipping(''); setNotes(''); setQuote(null); setShipId('')
  }

  /** Confere os dados e devolve o que vai para o banco (ou a mensagem do que falta). */
  function build(): object | string {
    if (name.trim().length < 3) return 'Informe o nome do cliente.'
    const items = []
    for (const [n, l] of lines.entries()) {
      const p = productOf(l), q = parseNumber(l.qty), price = parseNumber(l.price), pos = lines.length > 1 ? ` no item ${n + 1}` : ''
      if (!l.product_id) return `Escolha o produto${pos}.`
      if (!l.name.trim()) return `Informe o nome${pos}.`
      if (p?.option_values?.length && !l.option) return `Escolha ${(p.option_label || 'a opção').toLowerCase()}${pos}.`
      if (p?.option2_values?.length && !l.option2) return `Escolha ${(p.option2_label || 'a segunda opção').toLowerCase()}${pos}.`
      if (!(q > 0)) return `Quantidade inválida${pos}.`
      if (!l.price.trim() || !(price >= 0)) return `Valor inválido${pos}.`
      const description = [l.option && `${p?.option_label || 'Opção'}: ${l.option}`, l.option2 && `${p?.option2_label || 'Opção'}: ${l.option2}`, l.note.trim() && `${p?.note_label || 'Observação'}: ${l.note.trim()}`].filter(Boolean).join(' · ')
      items.push({ product_id: p?.id ?? null, name: l.name.trim(), description: description || null, quantity: q, unit_price: round(price) })
    }
    if (!(disc >= 0)) return 'Desconto inválido.'
    if (charged && (!shipping.trim() || !(ship >= 0))) return 'Informe o valor do frete (0 se for grátis).'
    if (!(total > 0)) return 'O total do pedido precisa ser maior que zero.'

    let address = savedAddress
    if (!address && delivery !== 'retirada') {
      const typed = Object.values(addr).some(v => v.trim())
      if (charged || typed) {
        if (cep.length !== 8) return 'Confira o CEP (8 números).'
        if (!addr.rua.trim() || !addr.numero.trim() || !addr.bairro.trim() || !addr.cidade.trim() || !addr.uf.trim()) return 'Complete o endereço: rua, número, bairro, cidade e UF.'
        address = `${addr.rua.trim()}, ${addr.numero.trim()}${addr.complemento.trim() ? ` - ${addr.complemento.trim()}` : ''}, ${addr.bairro.trim()}, ${addr.cidade.trim()}/${addr.uf.trim().toUpperCase()} · CEP ${fmtCep(cep)}`
      }
    }
    const price = ship > 0 ? money(ship) : 'grátis'
    const how = {
      envio: `${chosen ? `${shipLabel(chosen)}${chosen.days != null ? `, ${shipDays(chosen.days)}` : ''}` : 'Envio'}, ${price}`,
      motoboy: `Motoboy, ${price}`,
      retirada: 'Retirada (combinar com o cliente)',
      a_combinar: 'Frete a combinar com o cliente (não cobrado no pedido)',
    }[delivery]
    return {
      customer_id: customer?.id ?? null, nome: name.trim(), endereco: savedAddress ? null : address,
      items, discount: round(disc), shipping: round(ship),
      delivery_method: delivery === 'retirada' ? 'retira_local' : delivery === 'envio' && /correios/i.test(chosen?.company ?? '') ? 'correios_sedex' : 'entrega',
      delivery_info: [how, name.trim(), delivery !== 'retirada' && address].filter(Boolean).join(' · '),
      notes: notes.trim(),
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const p = build()
    if (typeof p === 'string') return setError(p)
    setError(null); setBusy(true)
    const { data, error } = await supabase.rpc('wa_close_order', { p_conv: conv.id, p })
    if (error) { setBusy(false); return setError(friendlyError(error)) }
    const o = data as { order_id: string; number: number }
    toast(`Pedido nº ${o.number} criado.`)
    reset() // o pedido já existe: daqui em diante é só cobrar pela lista de pedidos
    await prepare(o.order_id, pay)
    await onChanged()
    setBusy(false)
  }

  /** Gera a cobrança e deixa a mensagem pronta para conferir e enviar. */
  async function prepare(orderId: string, method: Pay) {
    let link: string | null = null, code: string | null = null
    if (method !== 'combinar') {
      const { data, error } = await supabase.rpc('wa_order_charge', { p_order: orderId, p_method: method })
      const r = data as { ok: boolean; error?: string; link: string | null; pix: string | null } | null
      if (error || !r?.ok) return setError(`O pedido está salvo, mas não consegui gerar a cobrança: ${error ? friendlyError(error) : r?.error} Tente de novo nos pedidos acima.`)
      link = r.link; code = r.pix
    }
    const [ov, it] = await Promise.all([
      supabase.from('orders_v').select('number, total, paid, balance, discount, shipping, delivery_method, delivery_info').eq('id', orderId).single(),
      supabase.from('order_items').select('*').eq('order_id', orderId).order('position'),
    ])
    if (ov.error || it.error) return setError(friendlyError(ov.error ?? it.error))
    const o = ov.data as { number: number; total: number; paid: number; balance: number; discount: number; shipping: number; delivery_method: keyof typeof DELIVERY_METHOD; delivery_info: string | null }
    const text = [
      `*Pedido nº ${o.number}*`,
      ...(it.data as OrderItem[]).map(i => `${brNumber(Number(i.quantity))}x ${i.name}${i.description ? ` (${i.description})` : ''}: ${money(round(Number(i.quantity) * Number(i.unit_price)))}`),
      Number(o.discount) > 0 && `Desconto: ${money(o.discount)}`,
      Number(o.shipping) > 0 && `Frete: ${money(o.shipping)}`,
      `*Total: ${money(o.total)}*`,
      Number(o.paid) > 0 && `Já recebido: ${money(o.paid)}\n*Falta pagar: ${money(o.balance)}*`,
      `\nEntrega: ${o.delivery_info || DELIVERY_METHOD[o.delivery_method]}`,
      link && `\nPara pagar com cartão, PIX ou boleto, é só abrir o link:\n${link}`,
      code && '\nPara pagar com PIX, copie o código da próxima mensagem e cole no aplicativo do seu banco.',
      (link || code) && 'Assim que o pagamento for aprovado, seu pedido entra na produção.',
    ].filter(Boolean).join('\n')
    setCharge({ number: o.number, text, code })
  }

  async function chargeOrder(id: string, method: Pay) {
    setBusy(true); setError(null); setCharge(null)
    await prepare(id, method)
    setBusy(false)
  }

  async function sendCharge() {
    if (!charge || busy) return
    setBusy(true)
    let left = charge
    try {
      // o que já foi enviado sai da fila: se o código falhar, "Enviar" manda só ele
      if (left.text.trim()) {
        await waCall('send', { conversation_id: conv.id, text: left.text.trim() })
        left = { ...left, text: '' }; setCharge(left)
      }
      if (left.code) await waCall('send', { conversation_id: conv.id, text: left.code })
      setCharge(null)
      toast('Enviado ao cliente.')
    } catch (err) { toast((err as Error).message, 'error') }
    await onChanged()
    setBusy(false)
  }

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); toast('Copiado.') }
    catch { toast('Não consegui copiar. Selecione o texto e copie.', 'error') }
  }

  return (
    <div className="conv-order">
      {orders.length > 0 && <fieldset className="panel"><legend>Pedidos desta conversa</legend>
        {orders.map(o => {
          const unpaid = Number(o.total) > Number(o.paid)
          return (
            <div key={o.id} className="conv-order-row">
              <div><Link to={`/gestor/pedidos/${o.id}`}>Pedido nº {o.number}</Link>{o.bot && <span className="muted small"> · robô</span>}</div>
              <div>{money(o.total)} · {unpaid
                ? <span className="txt-red">{Number(o.paid) > 0 ? `falta ${money(Number(o.total) - Number(o.paid))}` : 'aguardando pagamento'}</span>
                : <span>pago · {STATUS[o.status].label}</span>}</div>
              {unpaid && <div className="row-actions wrap">
                {Number(o.paid) === 0 && <button type="button" className="btn btn-outline" disabled={busy} onClick={() => chargeOrder(o.id, 'link')}>Link de pagamento</button>}
                <button type="button" className="btn btn-outline" disabled={busy} onClick={() => chargeOrder(o.id, 'pix')}>PIX</button>
              </div>}
            </div>)
        })}
      </fieldset>}

      {charge && <fieldset className="panel highlight"><legend>Enviar pedido nº {charge.number} ao cliente</legend>
        {charge.text && <label>Mensagem (pode editar)
          <textarea rows={11} value={charge.text} readOnly={busy} onChange={e => setCharge({ ...charge, text: e.target.value })} /></label>}
        {charge.code && <label>PIX copia e cola (vai em outra mensagem)<textarea rows={3} readOnly value={charge.code} /></label>}
        <div className="row-actions wrap">
          {open
            ? <button type="button" className="btn btn-primary" disabled={busy} onClick={sendCharge}>{busy ? 'Enviando...' : 'Enviar na conversa'}</button>
            : <a className="btn btn-whats" href={waLink(conv.wa_id, [charge.text, charge.code].filter(Boolean).join('\n\n'))} target="_blank" rel="noopener">Abrir no WhatsApp</a>}
          <button type="button" className="btn btn-outline" onClick={() => copy(charge.code ?? charge.text)}>{charge.code ? 'Copiar PIX' : 'Copiar'}</button>
          <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setCharge(null)}>Fechar</button>
        </div>
        {!open && <p className="muted small">Passaram mais de 24h da última mensagem do cliente, então não dá para enviar por aqui.</p>}
      </fieldset>}

      {error && <div className="alert error" role="alert">{error}</div>}

      {!charge && <form onSubmit={submit} noValidate>
        <fieldset className="panel"><legend>{orders.length ? 'Novo pedido' : 'Produtos'}</legend>
          {lines.map((l, n) => {
            const p = productOf(l)
            return (
              <div key={l.key} className="conv-order-item">
                <label>Produto{lines.length > 1 ? ` ${n + 1}` : ''}
                  <select value={l.product_id} onChange={e => {
                    const np = products.find(x => x.id === e.target.value)
                    setLine(l.key, np ? { product_id: np.id, name: np.name, price: brNumber(Number(np.price).toFixed(2)), option: '', option2: '', note: '' }
                      : { product_id: e.target.value, name: '', option: '', option2: '', note: '', price: '' })
                  }}>
                    <option value="">Escolha...</option>
                    {products.map(x => <option key={x.id} value={x.id}>{x.name} ({money(x.price)}){x.published ? '' : ' · fora da loja'}</option>)}
                    <option value="avulso">Item personalizado (fora do catálogo)</option>
                  </select></label>
                {l.product_id === 'avulso' && <label>Nome do item<input value={l.name} onChange={e => setLine(l.key, { name: e.target.value })} /></label>}
                {!!p?.option_values?.length && <label>{p.option_label || 'Opção'}
                  <select value={l.option} onChange={e => setLine(l.key, { option: e.target.value })}>
                    <option value="">Escolha...</option>
                    {p.option_values.map(o => <option key={o}>{o}</option>)}
                  </select></label>}
                {!!p?.option2_values?.length && <label>{p.option2_label || 'Opção'}
                  <select value={l.option2} onChange={e => setLine(l.key, { option2: e.target.value })}>
                    <option value="">Escolha...</option>
                    {p.option2_values.map(o => <option key={o}>{o}</option>)}
                  </select></label>}
                {l.product_id && <label>{p?.note_label || 'Observação'}<input value={l.note} onChange={e => setLine(l.key, { note: e.target.value })} /></label>}
                <div className="conv-order-pair">
                  <label>Quantidade<input inputMode="numeric" value={l.qty} onChange={e => setLine(l.key, { qty: e.target.value })} /></label>
                  <label>Valor unit. (R$)<input inputMode="decimal" placeholder="0,00" value={l.price} onChange={e => setLine(l.key, { price: e.target.value })} /></label>
                </div>
                {(l.product_id || lines.length > 1) && <div className="row-actions wrap">
                  {l.product_id && <button type="button" className="link" onClick={() => setLines(ls => ls.flatMap(x => x.key === l.key ? [x, { ...l, key: ++lineKey, note: '' }] : [x]))}>Repetir com outro detalhe</button>}
                  {lines.length > 1 && <button type="button" className="link" onClick={() => setLines(ls => ls.filter(x => x.key !== l.key))}>Remover</button>}
                </div>}
              </div>)
          })}
          <button type="button" className="btn btn-outline" onClick={() => setLines(ls => [...ls, newLine()])}>+ Outro produto</button>
        </fieldset>

        <fieldset className="panel"><legend>Cliente e entrega</legend>
          <label>Nome completo<input value={name} placeholder={conv.profile_name ?? ''} onChange={e => setName(e.target.value)} /></label>
          <p className="muted small">{customer ? 'Cliente já cadastrado.' : 'O cadastro é feito sozinho ao concluir.'}</p>
          <label>Entrega
            <select value={delivery} onChange={e => { setDelivery(e.target.value as Delivery); setShipping(''); setQuote(null) }}>
              {Object.entries(DELIVERY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></label>
          {delivery !== 'retirada' && <>
            {customer?.address && <label className="check"><input type="checkbox" checked={useSaved} onChange={e => setUseSaved(e.target.checked)} /> <span>Usar o endereço do cadastro: {customer.address}</span></label>}
            {!savedAddress && <>
              <label>CEP<input inputMode="numeric" maxLength={9} placeholder="00000-000" value={addr.cep} onChange={setA('cep')} /></label>
              <label>Rua / avenida<input value={addr.rua} onChange={setA('rua')} /></label>
              <div className="conv-order-pair">
                <label>Número<input value={addr.numero} onChange={setA('numero')} /></label>
                <label>Complemento<input value={addr.complemento} onChange={setA('complemento')} /></label>
              </div>
              <label>Bairro<input value={addr.bairro} onChange={setA('bairro')} /></label>
              <div className="conv-order-pair city">
                <label>Cidade<input value={addr.cidade} onChange={setA('cidade')} /></label>
                <label>UF<input maxLength={2} value={addr.uf} onChange={setA('uf')} /></label>
              </div>
            </>}
          </>}
          {delivery === 'envio' && <>
            <button type="button" className="btn btn-outline" disabled={quoting} onClick={calcFrete}>{quoting ? 'Calculando...' : 'Calcular frete'}</button>
            {options && <div className="ship-options" role="radiogroup" aria-label="Opções de frete">
              {options.map(o => (
                <label key={o.id} className={`ship-option${shipId === o.id ? ' on' : ''}`}>
                  <input type="radio" name="frete-atendimento" checked={shipId === o.id} onChange={() => pickShip(o)} />
                  <span className="ship-name">{shipLabel(o)}{o.days != null && <span className="muted small">até {shipDays(o.days)}</span>}</span>
                  <strong>{shipPriceLabel(o)}</strong>
                </label>))}
            </div>}
          </>}
          {charged && <label>Frete cobrado (R$), 0 se for grátis<input inputMode="decimal" placeholder="0,00" value={shipping} onChange={e => setShipping(e.target.value)} /></label>}
        </fieldset>

        <fieldset className="panel"><legend>Pagamento</legend>
          <div className="ship-options">
            {(Object.keys(PAY) as Pay[]).map(k => (
              <label key={k} className={`ship-option${pay === k ? ' on' : ''}`}>
                <input type="radio" name="pagamento-atendimento" checked={pay === k} onChange={() => setPay(k)} />
                <span className="ship-name">{PAY[k][0]}<span className="muted small">{PAY[k][1]}</span></span><span />
              </label>))}
          </div>
          <label>Desconto (R$)<input inputMode="decimal" placeholder="0,00" value={discount} onChange={e => setDiscount(e.target.value)} /></label>
          <label>Observações do pedido (só você vê)<textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} /></label>
          <div className="conv-order-total"><span>Produtos {money(itemsTotal)}{charged && ship > 0 ? ` + frete ${money(ship)}` : ''}{disc > 0 ? ` - desconto ${money(disc)}` : ''}</span>
            <strong>Total {money(Math.max(0, total))}</strong></div>
          <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Salvando...' : pay === 'link' ? 'Concluir e gerar o link' : pay === 'pix' ? 'Concluir e gerar o PIX' : 'Concluir pedido'}</button>
          <p className="muted small">Nada é enviado ainda: você confere a mensagem antes.</p>
        </fieldset>
      </form>}
    </div>
  )
}
