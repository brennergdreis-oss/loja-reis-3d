import { useState } from 'react'
import { supabase, friendlyError } from '../lib/supabase'
import { useToast } from '../components/Toast'

const TABLES = ['store_settings', 'business_settings', 'categories', 'products', 'customers', 'suppliers', 'supplier_prices',
  'pricing_calcs', 'quotes', 'quote_items', 'orders', 'order_items', 'order_events', 'charges', 'payments', 'cash_entries', 'reviews', 'audit_log'] as const

async function fetchAll(table: string) {
  const rows: unknown[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(table).select('*').range(from, from + 999)
    if (error) throw error
    rows.push(...data)
    if (data.length < 1000) break
  }
  return rows
}

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = document.createElement('a'); a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export default function Backup() {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')

  async function exportJson() {
    setBusy(true)
    try {
      const data: Record<string, unknown[]> = {}
      for (const t of TABLES) data[t] = await fetchAll(t)
      download(`backup-loja-reis-3d-${stamp()}.json`, JSON.stringify({ exported_at: new Date().toISOString(), version: 1, data }, null, 1), 'application/json')
      toast('Backup gerado.')
    } catch (e) { toast(friendlyError(e), 'error') } finally { setBusy(false) }
  }
  async function exportCsv(table: string) {
    try {
      const rows = await fetchAll(table) as Record<string, unknown>[]
      if (!rows.length) return toast('Tabela vazia.', 'error')
      const cols = Object.keys(rows[0])
      const csv = '\ufeff' + [cols.join(';'), ...rows.map(r => cols.map(c => csvCell(r[c])).join(';'))].join('\n')
      download(`${table}-${stamp()}.csv`, csv, 'text/csv;charset=utf-8')
    } catch (e) { toast(friendlyError(e), 'error') }
  }

  return (
    <section>
      <div className="page-head"><h1>Backup e dados</h1></div>
      <div className="panel">
        <h3>Backup completo</h3>
        <p>Baixa um arquivo com todos os dados do sistema (produtos, clientes, pedidos, pagamentos, caixa, histórico). Guarde em um local seguro, como Google Drive. Recomendado: uma vez por semana.</p>
        <button className="btn btn-primary" disabled={busy} onClick={exportJson}>{busy ? 'Gerando...' : 'Baixar backup completo (.json)'}</button>
      </div>
      <div className="panel">
        <h3>Planilhas (CSV para Excel)</h3>
        <div className="row-actions wrap">
          {(['products', 'customers', 'orders', 'order_items', 'payments', 'cash_entries', 'suppliers'] as const).map(t => (
            <button key={t} className="btn btn-outline" onClick={() => exportCsv(t)}>{{ products: 'Produtos', customers: 'Clientes', orders: 'Pedidos', order_items: 'Itens dos pedidos', payments: 'Pagamentos', cash_entries: 'Fluxo de caixa', suppliers: 'Fornecedores' }[t]}</button>
          ))}
        </div>
      </div>
      <div className="panel">
        <h3>Recuperação</h3>
        <p className="muted">Toda alteração ou exclusão de pagamentos e lançamentos do caixa fica registrada no histórico de auditoria (incluído no backup), o que permite reconstruir valores. Exclusões importantes pedem confirmação, e pedidos com pagamentos não podem ser apagados. Para restaurar um backup, peça ao Claude no projeto.</p>
      </div>
    </section>
  )
}
