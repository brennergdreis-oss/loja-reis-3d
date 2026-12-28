import { useEffect, useRef, useState } from 'react'
import { supabase, friendlyError } from '../lib/supabase'
import type { Customer, OrderItem, OrderV } from '../lib/types'
import { useStoreSettings } from '../lib/useStoreSettings'
import { useToast } from '../components/Toast'
import { fmtCep } from '../lib/cart'
import { EMPTY_LABEL_ADDRESS, LABEL_SIZE, fillByCep, itemsText, labelHtml, missingFields, orderRecipient, type LabelAddress, type LabelPaper } from '../lib/shipLabel'

const PAPER_KEY = 'reis3d-papel-etiqueta'
const MM = 96 / 25.4

/** Etiqueta para colar no pacote dos Correios, já preenchida com o pedido. */
export function ShipLabelDialog({ order, customer, items, onClose }: { order: OrderV; customer: Customer; items: OrderItem[]; onClose: () => void }) {
  const toast = useToast()
  const store = useStoreSettings()
  const frame = useRef<HTMLIFrameElement>(null)
  const [to, setTo] = useState<LabelAddress>(() => orderRecipient(order.delivery_info, customer))
  const [from, setFrom] = useState<LabelAddress | null>(null)
  const savedFrom = useRef('')
  const [busy, setBusy] = useState(false)
  const [editFrom, setEditFrom] = useState(false)
  const [products, setProducts] = useState(() => itemsText(items))
  const [showProducts, setShowProducts] = useState(true)
  const [paper, setPaper] = useState<LabelPaper>(() => localStorage.getItem(PAPER_KEY) === 'termica' ? 'termica' : 'a4')

  useEffect(() => {
    supabase.from('shipping_settings').select('*').eq('id', 1).single().then(({ data, error }) => {
      if (error) toast(friendlyError(error), 'error')
      const s = data as { sender?: Partial<LabelAddress> | null; origin_cep: string | null } | null
      const v = { ...EMPTY_LABEL_ADDRESS, nome: store.company_name, cep: s?.origin_cep ? fmtCep(s.origin_cep) : '', ...s?.sender }
      if (s?.sender) savedFrom.current = JSON.stringify(v)
      setFrom(v); setEditFrom(missingFields(v).length > 0)
    })
  }, [])
  // completa o que faltar pelo CEP, sem trocar o que já está escrito
  useEffect(() => { let on = true; fillByCep(to).then(p => { if (on && Object.keys(p).length) setTo(a => ({ ...a, ...p })) }); return () => { on = false } }, [to.cep])
  useEffect(() => { let on = true; if (from) fillByCep(from).then(p => { if (on && Object.keys(p).length) setFrom(a => ({ ...a!, ...p })) }); return () => { on = false } }, [from?.cep])

  if (!from) return null
  const missTo = missingFields(to), missFrom = missingFields(from)
  const ready = !missTo.length && !missFrom.length
  const [w, h] = LABEL_SIZE[paper]
  const scale = Math.min(1, 310 / (w * MM))

  const label = { number: order.number, to, from, products: showProducts ? products : '', paper }

  function saveSender() {
    const now = JSON.stringify(from)
    if (now === savedFrom.current) return
    supabase.from('shipping_settings').update({ sender: from }).eq('id', 1).then(({ error }) => {
      if (error) return toast(`A etiqueta saiu, mas o remetente não foi salvo: ${friendlyError(error)}`, 'error')
      savedFrom.current = now; toast('Remetente salvo para as próximas etiquetas.')
    })
  }
  function print() {
    // imprime a própria prévia (no toque do botão: o Safari exige)
    const win = frame.current?.contentWindow
    if (!win) return
    win.focus(); win.print()
    saveSender()
  }
  async function savePdf() {
    setBusy(true)
    try {
      const { downloadLabelPdf } = await import('../lib/shipLabelPdf')
      downloadLabelPdf(label)
      saveSender()
    } catch (e) { toast(friendlyError(e), 'error') } finally { setBusy(false) }
  }
  function choosePaper(p: LabelPaper) { setPaper(p); localStorage.setItem(PAPER_KEY, p) }

  const fields = (a: LabelAddress, set: (v: LabelAddress) => void) => {
    const f = (k: keyof LabelAddress, label: string, max: number) => (
      <label>{label}<input value={a[k]} maxLength={max} inputMode={k === 'cep' ? 'numeric' : undefined}
        onChange={e => set({ ...a, [k]: k === 'uf' ? e.target.value.toUpperCase() : e.target.value })} /></label>)
    return <>
      {f('nome', 'Nome', 80)}{f('rua', 'Rua e número', 120)}{f('complemento', 'Complemento e bairro', 120)}
      <div className="ship-label-city">{f('cep', 'CEP', 10)}{f('cidade', 'Cidade', 60)}{f('uf', 'UF', 2)}</div>
    </>
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal ship-label" role="dialog" aria-label="Envio pelos Correios">
        <h2>Envio pelos Correios · pedido nº {order.number}</h2>
        <div className="ship-label-cols">
          <div>
            <h3>Destinatário</h3>
            {missTo.length > 0 && <p className="alert error small">Falta no endereço do cliente: {missTo.join(', ')}.</p>}
            {fields(to, setTo)}
            <label className="check"><input type="checkbox" checked={showProducts} onChange={e => setShowProducts(e.target.checked)} /> Mostrar o produto na etiqueta</label>
            {showProducts && <label>Produto<textarea rows={Math.min(5, Math.max(2, products.split('\n').length))} value={products} onChange={e => setProducts(e.target.value)} /></label>}
            <h3>Remetente</h3>
            {editFrom ? <>
              {missFrom.length > 0 && <p className="alert error small">Preencha uma vez só, depois fica salvo. Falta: {missFrom.join(', ')}.</p>}
              {fields(from, setFrom)}
            </> : <p className="small">{from.nome} · {from.rua} <button type="button" className="link" onClick={() => setEditFrom(true)}>Alterar</button></p>}
          </div>
          <div>
            <h3>Papel</h3>
            <label className="check"><input type="radio" name="papel" checked={paper === 'a4'} onChange={() => choosePaper('a4')} /> Folha A4 comum (recortar e colar)</label>
            <label className="check"><input type="radio" name="papel" checked={paper === 'termica'} onChange={() => choosePaper('termica')} /> Etiqueta 10 x 15 cm (térmica)</label>
            <div className="ship-label-preview" style={{ width: w * MM * scale, height: h * MM * scale }}>
              <iframe ref={frame} title="Prévia da etiqueta" tabIndex={-1} srcDoc={labelHtml(label)}
                style={{ width: `${w}mm`, height: `${h}mm`, transform: `scale(${scale})` }} />
            </div>
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose}>Fechar</button>
          <button type="button" className="btn btn-outline" disabled={!ready || busy} onClick={savePdf} title="Para mandar e imprimir em outro computador">Salvar em PDF</button>
          <button type="button" className="btn btn-primary" disabled={!ready} onClick={print}>Imprimir etiqueta</button>
        </div>
      </div>
    </div>
  )
}
