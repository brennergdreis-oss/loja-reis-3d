import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { QuoteV } from '../lib/types'
import { money } from '../lib/format'
import { QUOTE_STATUS, fmtDate, today } from '../lib/labels'
import { useToast } from '../components/Toast'

export default function QuotesAdmin() {
  const toast = useToast()
  const [list, setList] = useState<QuoteV[] | null>(null)
  useEffect(() => {
    supabase.from('quotes_v').select('*').order('number', { ascending: false }).then(({ data, error }) => {
      if (error) { toast(friendlyError(error), 'error'); return setList([]) }
      setList(data as QuoteV[])
    })
  }, [])
  const t = today()
  return (
    <section>
      <div className="page-head"><h1>Orçamentos</h1><Link className="btn btn-primary" to="/gestor/orcamentos/novo">+ Novo orçamento</Link></div>
      {list && list.length === 0 && <p className="empty">Nenhum orçamento ainda.</p>}
      <div className="admin-list">
        {list?.map(q => {
          const expired = q.status === 'aberto' && q.valid_until && q.valid_until < t
          return (
            <Link key={q.id} to={`/gestor/orcamentos/${q.id}`} className="admin-row clickable">
              <div className="grow"><strong>nº {q.number} · {q.customer_name}</strong>
                <div className="muted small">{fmtDate(q.created_at)} · {money(q.total)}{q.valid_until ? ` · válido até ${fmtDate(q.valid_until)}` : ''}</div></div>
              {expired ? <span className="status st-red">Vencido</span> : <span className={`status ${QUOTE_STATUS[q.status].cls}`}>{QUOTE_STATUS[q.status].label}</span>}
            </Link>)
        })}
      </div>
    </section>
  )
}
