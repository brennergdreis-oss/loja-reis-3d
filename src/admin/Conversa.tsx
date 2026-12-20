import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import { CONV_SELECT, SOURCES, STAGES, convName, formatWa, waCall, windowOpen, type WaConversation, type WaMessage, type WaSource, type WaStage } from '../lib/whatsapp'
import { STATUS, fmtDateTime } from '../lib/labels'
import { money } from '../lib/format'
import type { OrderStatus } from '../lib/types'
import { useToast } from '../components/Toast'

const STATUS_ICON: Record<string, string> = { enviada: '✓', entregue: '✓✓', lida: '✓✓ lida', falhou: '⚠ falhou' }

export default function Conversa() {
  const { id } = useParams()
  const toast = useToast()
  const [c, setC] = useState<WaConversation | null>(null)
  const [msgs, setMsgs] = useState<WaMessage[]>([])
  const [text, setText] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [missing, setMissing] = useState(false)
  // pedidos que o robô lançou no Gestor a partir desta conversa
  const [botOrders, setBotOrders] = useState<{ id: string; number: number; total: number; paid: number; status: OrderStatus }[]>([])
  const endRef = useRef<HTMLDivElement>(null)
  const lastCount = useRef(0)
  const serverNotes = useRef<string | null>(null)

  async function load(first = false) {
    const [conv, m] = await Promise.all([
      supabase.from('wa_conversations').select(CONV_SELECT).eq('id', id!).maybeSingle(),
      supabase.from('wa_messages').select('*').eq('conversation_id', id!).order('created_at').limit(1000),
    ])
    if (conv.error || m.error) { if (first) toast(friendlyError(conv.error ?? m.error), 'error'); return }
    if (!conv.data) { setMissing(true); return }
    const cv = conv.data as unknown as WaConversation
    setC(cv)
    // Atualiza as anotações (o robô também escreve nelas) sem apagar o que você está digitando
    setNotes(n => (first || n === (serverNotes.current ?? '')) ? (cv.notes ?? '') : n)
    serverNotes.current = cv.notes
    setMsgs(m.data as WaMessage[])
    const bo = await supabase.from('wa_bot_orders').select('order_id').eq('conversation_id', cv.id)
    const ids = bo.error ? [] : (bo.data as { order_id: string }[]).map(x => x.order_id)
    if (ids.length) {
      const ov = await supabase.from('orders_v').select('id, number, total, paid, status').in('id', ids).order('number', { ascending: false })
      if (!ov.error) setBotOrders(ov.data as typeof botOrders)
    } else setBotOrders([])
    if (cv.unread > 0) await supabase.from('wa_conversations').update({ unread: 0 }).eq('id', cv.id)
  }
  useEffect(() => {
    load(true)
    const t = setInterval(() => load(), 4000)
    return () => clearInterval(t)
  }, [id])
  useEffect(() => {
    if (msgs.length !== lastCount.current) { lastCount.current = msgs.length; endRef.current?.scrollIntoView({ block: 'end' }) }
  }, [msgs])

  async function patch(values: Partial<WaConversation>, okMsg?: string) {
    if (!c) return
    const { error } = await supabase.from('wa_conversations').update(values).eq('id', c.id)
    if (error) return toast(friendlyError(error), 'error')
    setC({ ...c, ...values }); if (okMsg) toast(okMsg)
  }

  async function closeConversation() {
    if (!c) return
    if (!confirm('Encerrar este atendimento? A conversa vai para Concluído e, quando o cliente mandar a próxima mensagem, o robô começa um atendimento novo.')) return
    const { error } = await supabase.rpc('wa_close_conversation', { p_conv: c.id })
    if (error) return toast(friendlyError(error), 'error')
    toast('Atendimento encerrado. O robô atende a próxima mensagem do cliente.')
    load()
  }

  async function send(e: FormEvent) {
    e.preventDefault()
    if (!c || !text.trim()) return
    setBusy(true)
    try { await waCall('send', { conversation_id: c.id, text: text.trim() }); setText(''); await load() }
    catch (err) { toast((err as Error).message, 'error') }
    setBusy(false)
  }

  async function createCustomer() {
    if (!c) return
    const name = prompt('Nome do cliente:', c.profile_name ?? '')?.trim()
    if (!name) return
    const { data, error } = await supabase.from('customers').insert({ name, whatsapp: formatWa(c.wa_id) }).select('id').single()
    if (error) return toast(friendlyError(error), 'error')
    await patch({ customer_id: data.id }, 'Cliente cadastrado e ligado à conversa.')
    load()
  }

  if (missing) return <p className="empty">Conversa não encontrada. <Link className="link" to="/gestor/atendimento">Voltar</Link></p>
  if (!c) return <p className="muted">Carregando...</p>
  const open = windowOpen(c)

  return (
    <section>
      <Link to="/gestor/atendimento" className="back">← Atendimento</Link>
      <div className="page-head">
        <div><h1>{convName(c)}</h1><div className="muted">{formatWa(c.wa_id)}{c.profile_name && c.customers?.name ? ` · no WhatsApp: ${c.profile_name}` : ''}</div></div>
        <div className="row-actions wrap">
          {c.mode === 'robo'
            ? <button className="btn btn-primary" onClick={() => patch({ mode: 'humano' }, 'Você assumiu a conversa. O robô parou de responder este cliente.')}>Assumir conversa</button>
            : <button className="btn btn-outline" onClick={() => patch({ mode: 'robo', needs_human: false }, 'O robô voltou a responder este cliente.')}>Devolver ao robô</button>}
          <button className="btn btn-outline" onClick={closeConversation} title="Fecha este atendimento; a próxima mensagem do cliente começa do zero com o robô">Encerrar atendimento</button>
          <a className="btn btn-whats" href={`https://wa.me/${c.wa_id}`} target="_blank" rel="noopener">Abrir no WhatsApp</a>
        </div>
      </div>

      <div className="chat-layout">
        <div className="chat">
          <div className="chat-mode">{c.mode === 'robo' ? '🤖 O robô está respondendo este cliente.' : '👤 Você está atendendo. O robô não responde até você devolver.'}</div>
          <div className="chat-msgs">
            {msgs.length === 0 && <p className="muted center">Sem mensagens.</p>}
            {msgs.map(m => (
              <div key={m.id} className={`bubble ${m.direction === 'in' ? 'in' : m.author === 'robo' ? 'bot' : 'out'}`}>
                {m.direction === 'out' && <div className="bubble-author">{m.author === 'robo' ? 'Robô' : 'Você'}</div>}
                <div className="bubble-text">{m.body}</div>
                <div className="bubble-meta">{fmtDateTime(m.created_at)}{m.direction === 'out' && m.status ? ` · ${STATUS_ICON[m.status] ?? m.status}` : ''}</div>
                {m.error && <div className="bubble-error">{m.error}</div>}
              </div>
            ))}
            <div ref={endRef} />
          </div>
          {open ? (
            <form className="chat-compose" onSubmit={send}>
              <textarea rows={2} placeholder="Escreva sua resposta..." value={text} onChange={e => setText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(e) } }} />
              <button className="btn btn-primary" disabled={busy || !text.trim()}>{busy ? 'Enviando...' : 'Enviar'}</button>
            </form>
          ) : (
            <div className="alert error" style={{ margin: 12 }}>Passaram mais de 24h desde a última mensagem do cliente. Pela regra do WhatsApp, você só pode responder por aqui quando ele mandar mensagem de novo. Use "Abrir no WhatsApp" se precisar falar com ele.</div>
          )}
        </div>

        <aside>
          <fieldset className="panel"><legend>Cliente</legend>
            <label>Etapa
              <select value={c.stage} onChange={e => patch({ stage: e.target.value as WaStage })}>
                {STAGES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select></label>
            <label>Origem (de onde veio)
              <select value={c.source} onChange={e => patch({ source: e.target.value as WaSource })}>
                {Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></label>
            {c.source_detail && <p className="muted small" style={{ marginTop: -6 }}>{c.source_detail}</p>}
            <div className="kv"><span>Primeiro contato</span>{fmtDateTime(c.created_at)}</div>
            <div className="kv"><span>Cadastro</span>{c.customer_id
              ? <Link to={`/gestor/clientes/${c.customer_id}`}>Ver cliente</Link>
              : <button className="btn btn-outline" onClick={createCustomer}>Cadastrar cliente</button>}</div>
            {c.customer_id && <div className="row-actions wrap" style={{ marginTop: 10 }}>
              <Link className="btn btn-outline" to="/gestor/pedidos/novo">Novo pedido</Link>
              <Link className="btn btn-outline" to="/gestor/orcamentos/novo">Novo orçamento</Link>
            </div>}
          </fieldset>
          {botOrders.length > 0 && <fieldset className="panel"><legend>Pedidos feitos pelo robô</legend>
            {botOrders.map(b => (
              <div key={b.id} className="kv"><span><Link to={`/gestor/pedidos/${b.id}`}>Pedido nº {b.number}</Link></span>
                {money(b.total)} · {Number(b.paid) === 0 && Number(b.total) > 0 ? <span className="txt-red">aguardando pagamento</span> : STATUS[b.status].label}</div>
            ))}
          </fieldset>}
          <fieldset className="panel"><legend>Anotações</legend>
            <textarea rows={5} value={notes} onChange={e => setNotes(e.target.value)} placeholder="O que o cliente quer, combinados..." />
            <button className="btn btn-outline" style={{ marginTop: 8 }} disabled={notes === (c.notes ?? '')} onClick={() => patch({ notes: notes.trim() || null }, 'Anotações salvas.')}>Salvar anotações</button>
          </fieldset>
        </aside>
      </div>
    </section>
  )
}
