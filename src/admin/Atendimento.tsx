import { useEffect, useMemo, useState, type DragEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import { CONV_SELECT, SOURCES, STAGES, convName, formatWa, type WaConversation, type WaSource, type WaStage } from '../lib/whatsapp'
import { fmtDateTime } from '../lib/labels'
import { normalizeSearch } from '../lib/format'
import { useToast } from '../components/Toast'

/** Atendimento do WhatsApp: Kanban de clientes (etapas) e lista de conversas. */
export default function Atendimento() {
  const toast = useToast()
  const nav = useNavigate()
  const [list, setList] = useState<WaConversation[] | null>(null)
  const [view, setView] = useState<'kanban' | 'lista'>(() => (localStorage.getItem('wa-view') as 'kanban' | 'lista') || 'kanban')
  const [q, setQ] = useState('')
  const [source, setSource] = useState<WaSource | ''>('')
  const [connected, setConnected] = useState<boolean | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)

  async function load() {
    const { data, error } = await supabase.from('wa_conversations').select(CONV_SELECT).order('last_message_at', { ascending: false }).limit(500)
    if (error) { toast(friendlyError(error), 'error'); setList([]); return }
    setList(data as unknown as WaConversation[])
  }
  useEffect(() => {
    load()
    supabase.from('whatsapp_settings').select('access_token,phone_number_id').eq('id', 1).single()
      .then(({ data }) => setConnected(!!(data?.access_token && data?.phone_number_id)))
    const t = setInterval(load, 8000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => { localStorage.setItem('wa-view', view) }, [view])

  const shown = useMemo(() => (list ?? []).filter(c =>
    (!source || c.source === source) &&
    normalizeSearch(`${convName(c)} ${c.wa_id} ${c.last_preview ?? ''}`).includes(normalizeSearch(q))), [list, q, source])

  const waiting = (list ?? []).filter(c => c.needs_human).length
  const unread = (list ?? []).reduce((s, c) => s + c.unread, 0)

  async function moveTo(id: string, stage: WaStage) {
    const prev = list
    setList(l => l?.map(c => c.id === id ? { ...c, stage } : c) ?? null)
    const { error } = await supabase.from('wa_conversations').update({ stage }).eq('id', id)
    if (error) { setList(prev); toast(friendlyError(error), 'error') }
  }
  function onDrop(e: DragEvent, stage: WaStage) {
    e.preventDefault()
    const id = e.dataTransfer.getData('text/plain') || dragId
    setDragId(null)
    if (id) moveTo(id, stage)
  }

  return (
    <section>
      <div className="page-head"><h1>Atendimento</h1>
        <div className="row-actions">
          <Link to="/gestor/atendimento/configurar" className="btn btn-outline">Configurar WhatsApp e robô</Link>
        </div>
      </div>
      {connected === false && <div className="alert error">O WhatsApp ainda não está conectado. As conversas aparecem aqui assim que o número for ligado em <Link className="link" to="/gestor/atendimento/configurar">Configurar</Link>.</div>}

      <div className="cards-3">
        <div className="stat"><span>Conversas</span><strong>{list?.length ?? '-'}</strong></div>
        <div className="stat"><span>Esperando você</span><strong className={waiting ? 'txt-red' : ''}>{waiting}</strong></div>
        <div className="stat"><span>Mensagens não lidas</span><strong>{unread}</strong></div>
      </div>

      <div className="filters">
        <input className="search small" type="search" placeholder="Buscar por nome, telefone ou mensagem..." value={q} onChange={e => setQ(e.target.value)} />
        <label>Origem
          <select className="inline-select" value={source} onChange={e => setSource(e.target.value as WaSource | '')}>
            <option value="">Todas</option>
            {Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select></label>
        <div className="chips" style={{ padding: 0 }}>
          <button className={`chip ${view === 'kanban' ? 'active' : ''}`} onClick={() => setView('kanban')}>Kanban</button>
          <button className={`chip ${view === 'lista' ? 'active' : ''}`} onClick={() => setView('lista')}>Conversas</button>
        </div>
      </div>

      {list && list.length === 0 && <p className="empty">Nenhuma conversa ainda. Quando um cliente mandar mensagem para o WhatsApp da loja, ela aparece aqui.</p>}

      {view === 'kanban' && list && list.length > 0 && (
        <div className="kanban">
          {STAGES.map(st => {
            const cards = shown.filter(c => c.stage === st.key)
            return (
              <div key={st.key} className="kanban-col" onDragOver={e => e.preventDefault()} onDrop={e => onDrop(e, st.key)}>
                <div className="kanban-head"><span className={`status ${st.cls}`}>{st.label}</span><span className="muted small">{cards.length}</span></div>
                {cards.map(c => (
                  <div key={c.id} className={`kanban-card ${c.needs_human ? 'alert-left' : ''}`} draggable
                    onDragStart={e => { e.dataTransfer.setData('text/plain', c.id); setDragId(c.id) }}
                    onClick={() => nav(`/gestor/atendimento/${c.id}`)}>
                    <ConvSummary c={c} />
                    <select className="inline-select kanban-move" value={c.stage} onClick={e => e.stopPropagation()} onChange={e => moveTo(c.id, e.target.value as WaStage)} aria-label="Mover para">
                      {STAGES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      )}

      {view === 'lista' && (
        <div className="admin-list">
          {shown.map(c => (
            <Link key={c.id} to={`/gestor/atendimento/${c.id}`} className={`admin-row clickable ${c.needs_human ? 'st-left-red' : ''}`}>
              <div className="grow"><ConvSummary c={c} /></div>
              <span className={`status ${STAGES.find(s => s.key === c.stage)?.cls}`}>{STAGES.find(s => s.key === c.stage)?.label}</span>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}

function ConvSummary({ c }: { c: WaConversation }) {
  return (
    <>
      <div className="conv-top">
        <strong>{convName(c)}</strong>
        {c.unread > 0 && <span className="unread">{c.unread}</span>}
      </div>
      <div className="muted small">{formatWa(c.wa_id)} · {fmtDateTime(c.last_message_at)}</div>
      {c.last_preview && <div className="conv-preview small">{c.last_preview}</div>}
      <div className="row-tags">
        <span className="tag tag-blue">{SOURCES[c.source]}</span>
        {c.mode === 'robo' ? <span className="tag tag-muted">🤖 Robô</span> : <span className="tag tag-green">👤 Você</span>}
        {c.needs_human && <span className="tag tag-red">Esperando você</span>}
      </div>
    </>
  )
}
