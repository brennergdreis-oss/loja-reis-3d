import { useState } from 'react'

/** Andamento do pedido como o banco devolve (loja_acompanhar / loja_pedido_andamento). */
export interface Andamento {
  ok: boolean; error?: string
  pedido: number; criado: string; status: string; entrega_status: string; entrega_metodo: string
  etapa: 1 | 2 | 3 | 4 | 5
  etapas: { recebido: string; producao: string | null; pronto: string | null; saiu: string | null; entregue: string | null }
  itens: { nome: string; detalhe: string | null; quantidade: number }[]
  total: number; pago: number; saldo: number
  rastreio: { codigo: string; link: string } | null
  cliente?: string; token?: string | null
}

const when = (d: string | null) => d ? new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : null

/** Linha do tempo: recebido, em produção, pronto, saiu para entrega, entregue (+ código de rastreio). */
export function OrderTimeline({ a }: { a: Andamento }) {
  const [copied, setCopied] = useState(false)
  const pickup = a.entrega_metodo === 'retira_local' && !a.rastreio
  // retirada não tem a etapa "saiu para entrega"
  const cur = pickup && a.etapa === 4 ? 3 : a.etapa
  const steps = [
    { n: 1, t: 'Pedido recebido', d: 'Recebemos o seu pedido.', at: a.etapas.recebido },
    { n: 2, t: 'Em produção', d: 'Sua peça está sendo impressa, camada por camada.', at: a.etapas.producao },
    { n: 3, t: pickup ? 'Pronto para retirar' : 'Pronto', d: pickup ? 'Já pode combinar a retirada com a gente.' : 'Peça pronta, embalando para o envio.', at: a.etapas.pronto },
    ...(pickup ? [] : [{ n: 4, t: 'Saiu para entrega', d: a.rastreio ? 'Acompanhe pelo código de rastreio abaixo.' : 'Seu pedido está a caminho.', at: a.etapas.saiu }]),
    { n: 5, t: pickup ? 'Retirado' : 'Entregue', d: pickup ? 'Pedido retirado. Obrigado!' : 'Pedido entregue. Obrigado pela compra!', at: a.etapas.entregue },
  ]

  async function copy() {
    if (!a.rastreio) return
    try { await navigator.clipboard.writeText(a.rastreio.codigo); setCopied(true); setTimeout(() => setCopied(false), 2500) } catch { /* sem permissão */ }
  }

  return (
    <div className="track">
      <ol className="track-steps">
        {steps.map(s => {
          const state = s.n < cur || cur === 5 ? 'done' : s.n === cur ? 'now' : 'next'
          return (
            <li key={s.n} className={`track-step ${state}`} aria-current={state === 'now' ? 'step' : undefined}>
              <span className="track-dot" aria-hidden="true">{state === 'done' ? '✓' : ''}</span>
              <div>
                <strong>{s.t}</strong>
                {state !== 'next' && <span className="muted small"> {when(s.at) ?? ''}</span>}
                {state === 'now' && <p className="small">{s.d}</p>}
              </div>
            </li>
          )
        })}
      </ol>
      {a.rastreio && (
        <div className="track-code">
          <span className="muted small">Código de rastreio</span>
          <strong className="track-code-n">{a.rastreio.codigo}</strong>
          <div className="row-actions wrap">
            <a className="btn btn-primary" href={a.rastreio.link} target="_blank" rel="noopener noreferrer">Rastrear entrega</a>
            <button type="button" className="btn btn-outline" onClick={copy}>{copied ? 'Copiado!' : 'Copiar código'}</button>
          </div>
        </div>
      )}
    </div>
  )
}
