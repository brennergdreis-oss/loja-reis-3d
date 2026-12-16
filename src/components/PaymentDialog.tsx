import { useState, type FormEvent } from 'react'
import { money, parseNumber } from '../lib/format'
import { PAY_METHOD, today } from '../lib/labels'
import type { Payment } from '../lib/types'

export interface PaymentInput { amount: number; method: Payment['method']; paid_on: string; notes: string; kind?: Payment['kind'] }

/** Diálogo para registrar recebimento. fixedAmount = valor travado (ex.: quitar saldo). */
export function PaymentDialog({ title, max, fixedAmount, showKind, onClose, onConfirm }: {
  title: string; max: number; fixedAmount?: number; showKind?: boolean
  onClose: () => void; onConfirm: (p: PaymentInput) => Promise<string | null>
}) {
  const [amount, setAmount] = useState(fixedAmount != null ? fixedAmount.toFixed(2).replace('.', ',') : '')
  const [method, setMethod] = useState<Payment['method']>('pix')
  const [kind, setKind] = useState<Payment['kind']>('entrada')
  const [date, setDate] = useState(today())
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    const v = Math.round(parseNumber(amount) * 100) / 100
    if (!(v > 0)) return setError('Informe um valor maior que zero.')
    if (v > max + 0.001) return setError(`O valor não pode passar do saldo pendente (${money(max)}).`)
    if (!date) return setError('Informe a data.')
    setBusy(true)
    const err = await onConfirm({ amount: v, method, paid_on: date, notes: notes.trim(), kind: showKind ? (v === max ? 'final' : kind) : undefined })
    setBusy(false)
    if (err) setError(err)
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="modal narrow" onSubmit={submit}>
        <h2>{title}</h2>
        <p className="muted">Saldo pendente: <strong>{money(max)}</strong></p>
        <div className="form-grid">
          <label>Valor recebido (R$)
            <input inputMode="decimal" value={amount} readOnly={fixedAmount != null} onChange={e => setAmount(e.target.value)} placeholder="0,00" autoFocus />
          </label>
          <label>Data<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
          <label>Forma de pagamento
            <select value={method} onChange={e => setMethod(e.target.value as Payment['method'])}>
              {Object.entries(PAY_METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          {showKind && (
            <label>Tipo
              <select value={kind} onChange={e => setKind(e.target.value as Payment['kind'])}>
                <option value="entrada">Entrada</option><option value="parcial">Parcial</option><option value="final">Final</option>
              </select>
            </label>
          )}
        </div>
        {fixedAmount == null && max > 0 && (
          <div className="quick">
            <button type="button" className="chip small" onClick={() => setAmount((Math.round(max * 50) / 100).toFixed(2).replace('.', ','))}>50%</button>
            <button type="button" className="chip small" onClick={() => setAmount(max.toFixed(2).replace('.', ','))}>Saldo total</button>
          </div>
        )}
        <label>Observação<input value={notes} onChange={e => setNotes(e.target.value)} /></label>
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Registrando...' : 'Confirmar recebimento'}</button>
        </div>
      </form>
    </div>
  )
}
