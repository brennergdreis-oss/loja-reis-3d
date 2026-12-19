import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { OrderV } from '../lib/types'
import { money } from '../lib/format'
import { fmtDateTime } from '../lib/labels'
import { autoPrintHere, autoPrintTick, loadReceipt, printOrderReceipt, receiptHtml, setAutoPrintHere } from '../lib/receipt'
import { useToast } from '../components/Toast'

interface Settings { auto_from: string | null; scope: 'robo' | 'todos'; reprint_on_change: boolean }
interface Printed { order_id: string; auto: boolean; copies: number; printed_at: string }

// Atalho do Windows: abre um Chrome separado que imprime sem perguntar (--kiosk-printing)
const BAT = [
  '@echo off',
  'rem Reis 3D - abre o Gestor numa janela do Chrome que imprime os pedidos sozinha',
  'set CHROME=%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe',
  'if not exist "%CHROME%" set CHROME=%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe',
  'if not exist "%CHROME%" set CHROME=%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe',
  `start "" "%CHROME%" --kiosk-printing --user-data-dir="%LocalAppData%\\Reis3D-Impressao" --new-window ${location.origin}/gestor/comprovantes`,
].join('\r\n') + '\r\n'

export default function Receipts() {
  const toast = useToast()
  const [s, setS] = useState<Settings | null>(null)
  const [here, setHere] = useState(autoPrintHere())
  const [orders, setOrders] = useState<OrderV[]>([])
  const [printed, setPrinted] = useState<Record<string, Printed>>({})
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    supabase.from('receipt_settings').select('*').eq('id', 1).single().then(({ data, error }) => {
      if (error) return toast(friendlyError(error), 'error')
      setS(data as Settings)
    })
  }, [])
  useEffect(() => {
    Promise.all([
      supabase.from('orders_v').select('*').order('created_at', { ascending: false }).limit(20),
      supabase.from('order_receipts').select('*'),
    ]).then(([o, r]) => {
      if (o.error || r.error) return toast(friendlyError(o.error ?? r.error), 'error')
      const list = (o.data as OrderV[]).filter(x => !x.marketplace_id)
      setOrders(list)
      setPrinted(Object.fromEntries((r.data as Printed[]).map(x => [x.order_id, x])))
      if (list[0] && preview === null) loadReceipt(list[0].id).then(d => setPreview(receiptHtml(d))).catch(() => setPreview(''))
    })
  }, [tick])
  // atualiza a lista enquanto a tela está aberta (a impressão roda no menu do Gestor)
  useEffect(() => { const t = setInterval(() => setTick(n => n + 1), 30_000); return () => clearInterval(t) }, [])

  async function save(patch: Partial<Settings>) {
    const { data, error } = await supabase.from('receipt_settings').update(patch).eq('id', 1).select().single()
    if (error) return toast(friendlyError(error), 'error')
    setS(data as Settings); toast('Configuração salva.')
  }

  async function toggleHere(on: boolean) {
    setAutoPrintHere(on); setHere(on)
    if (on && !s?.auto_from) await save({ auto_from: new Date().toISOString() })
    if (on) { const n = await autoPrintTick(); if (n) setTick(t => t + 1) }
  }

  async function print(o: OrderV) {
    setBusy(o.id)
    try { await printOrderReceipt(o.id); setTick(t => t + 1) }
    catch (e) { toast(friendlyError(e), 'error') } finally { setBusy(null) }
  }

  function downloadBat() {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([BAT], { type: 'application/octet-stream' }))
    a.download = 'Reis3D-Impressao.bat'; a.click(); URL.revokeObjectURL(a.href)
  }

  if (!s) return <p className="muted">Carregando...</p>
  const on = !!s.auto_from

  return (
    <section>
      <div className="page-head"><h1>Impressão de pedidos</h1></div>
      <p className="muted">Cada venda nova sai numa etiqueta de 10 x 15 cm na impressora térmica de casa (a mesma das etiquetas do Mercado Livre, Shopee e Melhor Envio), com cliente, endereço, CEP, todos os itens com as escolhas (clube, nome), quantidades, frete, total e pagamento.</p>

      <div className="panel">
        <h3>Impressão automática</h3>
        <label className="check"><input type="checkbox" checked={on}
          onChange={e => save({ auto_from: e.target.checked ? new Date().toISOString() : null })} /> Imprimir sozinho cada venda nova{on && s.auto_from ? ` (ligado em ${fmtDateTime(s.auto_from)}; pedidos anteriores não saem)` : ''}</label>
        <div style={{ margin: '8px 0 0 24px' }}>
          <label className="check"><input type="radio" name="scope" checked={s.scope === 'robo'} onChange={() => save({ scope: 'robo' })} /> Só vendas fechadas pelo atendente do WhatsApp (site e conversas)</label>
          <label className="check"><input type="radio" name="scope" checked={s.scope === 'todos'} onChange={() => save({ scope: 'todos' })} /> Todas as vendas, inclusive as que eu lançar no Gestor (Marketplaces ficam de fora)</label>
          <label className="check"><input type="checkbox" checked={s.reprint_on_change} onChange={e => save({ reprint_on_change: e.target.checked })} /> Imprimir de novo, marcado “ALTERADO”, se o pedido mudar depois (itens, endereço, frete)</label>
        </div>
        <hr />
        <label className="check"><input type="checkbox" checked={here} onChange={e => toggleHere(e.target.checked)} /> <b>Este computador</b> é o que fica ligado com a impressora</label>
        <p className="muted small">Só imprime o computador marcado aqui, com o Gestor aberto. Cada venda sai uma vez só, mesmo com o Gestor aberto em mais lugares. A venda aparece na impressora cerca de 1 minuto depois de fechada (espera o atendente terminar de montar o pedido).</p>
      </div>

      <div className="panel">
        <h3>Como deixar pronto no computador de casa (Windows)</h3>
        <ol className="small">
          <li>Instale a impressora de etiquetas com o programa do fabricante e, em Configurações do Windows &gt; Impressoras, marque ela como <b>impressora padrão</b> e o papel como <b>100 x 150 mm</b>.</li>
          <li>Baixe o atalho abaixo e abra. Ele abre uma janela própria do Chrome que imprime sem perguntar.</li>
          <li>Nessa janela, entre no Gestor e marque “Este computador é o que fica ligado com a impressora”. Deixe a janela aberta (pode minimizar).</li>
          <li>Para abrir sozinho quando o computador ligar: aperte Windows + R, digite <code>shell:startup</code> e copie o atalho para a pasta que abrir.</li>
        </ol>
        <div className="row-actions wrap">
          <button className="btn btn-outline" onClick={downloadBat}>Baixar atalho para Windows</button>
          {orders[0] && <button className="btn btn-outline" disabled={!!busy} onClick={() => print(orders[0])}>Imprimir teste (último pedido)</button>}
        </div>
      </div>

      <h2 className="section-title">Últimos pedidos</h2>
      {orders.length === 0 ? <p className="muted">Nenhum pedido ainda.</p> : <div className="table-wrap"><table className="table">
        <thead><tr><th>Pedido</th><th>Cliente</th><th>Criado</th><th className="r">Total</th><th>Impresso</th><th></th></tr></thead>
        <tbody>{orders.map(o => {
          const p = printed[o.id]
          return <tr key={o.id}>
            <td><Link to={`/gestor/pedidos/${o.id}`}>nº {o.number}</Link></td><td>{o.customer_name}</td>
            <td className="muted">{fmtDateTime(o.created_at)}</td><td className="r">{money(o.total)}</td>
            <td className="muted small">{p ? `${fmtDateTime(p.printed_at)}${p.copies > 1 ? ` (${p.copies} vezes)` : ''}${p.auto ? ' · sozinho' : ''}` : 'não'}</td>
            <td className="r"><button className="link" disabled={busy === o.id} onClick={() => print(o)}>{p ? 'Imprimir de novo' : 'Imprimir'}</button></td>
          </tr>
        })}</tbody>
      </table></div>}

      {preview && <>
        <h2 className="section-title">Como sai a etiqueta (último pedido)</h2>
        <iframe title="Prévia da etiqueta" srcDoc={preview}
          style={{ width: '100mm', height: '150mm', border: '1px solid #cbd5e1', background: '#fff', borderRadius: 4 }} />
      </>}
    </section>
  )
}
