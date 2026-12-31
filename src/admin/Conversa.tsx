import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import { CAPTION_MAX, CONV_SELECT, SOURCES, STAGES, convName, formatWa, mediaLinks, sendPhoto, waCall, windowOpen, type WaConversation, type WaMessage, type WaSource, type WaStage } from '../lib/whatsapp'
import { fmtDateTime } from '../lib/labels'
import { useToast } from '../components/Toast'
import { AudioRecorder } from './AudioRecorder'
import { ConversaPedido, type ConvOrder } from './ConversaPedido'

const STATUS_ICON: Record<string, string> = { enviada: '✓', entregue: '✓✓', lida: '✓✓ lida', falhou: '⚠ falhou' }

const MAX_PHOTOS = 10
interface Photo { file: File; url: string }

export default function Conversa() {
  const { id } = useParams()
  const toast = useToast()
  const [c, setC] = useState<WaConversation | null>(null)
  const [msgs, setMsgs] = useState<WaMessage[]>([])
  const [text, setText] = useState('')
  const [photos, setPhotos] = useState<Photo[]>([])           // escolhidas, ainda não enviadas
  const [links, setLinks] = useState<Record<string, string>>({}) // fotos e áudios guardados: caminho -> link temporário
  const [mediaErrors, setMediaErrors] = useState<Record<string, string>>({}) // foto ou áudio que não deu para baixar: mensagem -> motivo
  const mediaAsked = useRef(new Set<string>())
  const [recording, setRecording] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [missing, setMissing] = useState(false)
  // pedidos desta conversa: fechados aqui no Atendimento ou lançados pelo robô
  const [orders, setOrders] = useState<ConvOrder[]>([])
  const [tab, setTab] = useState<'cliente' | 'pedido'>('cliente')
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
    const [bo, mo] = await Promise.all([
      supabase.from('wa_bot_orders').select('order_id').eq('conversation_id', cv.id),
      supabase.from('wa_manual_orders').select('order_id').eq('conversation_id', cv.id),
    ])
    const bot = new Set((bo.data ?? []).map(x => x.order_id as string))
    const ids = [...bot, ...(mo.data ?? []).map(x => x.order_id as string)]
    if (ids.length) {
      const ov = await supabase.from('orders_v').select('id, number, total, paid, status').in('id', ids).order('number', { ascending: false })
      if (!ov.error) setOrders((ov.data as Omit<ConvOrder, 'bot'>[]).map(o => ({ ...o, bot: bot.has(o.id) })))
    } else if (!bo.error && !mo.error) setOrders([])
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

  useEffect(() => {
    const missingLinks = msgs.flatMap(m => m.media_path && !links[m.media_path] ? [m.media_path] : [])
    if (missingLinks.length) mediaLinks(missingLinks).then(l => { if (Object.keys(l).length) setLinks(old => ({ ...old, ...l })) })
  }, [msgs])

  // Foto ou áudio novo do cliente: traz da Meta e guarda. Uma tentativa por arquivo; depois, só pelo botão.
  async function fetchMedia(messageId: string) {
    mediaAsked.current.add(messageId)
    setMediaErrors(old => ({ ...old, [messageId]: '' }))
    try {
      const { media_path } = await waCall<{ media_path: string }>('media', { message_id: messageId })
      setMsgs(list => list.map(m => m.id === messageId ? { ...m, media_path } : m))
    } catch (err) { setMediaErrors(old => ({ ...old, [messageId]: (err as Error).message })) }
  }
  useEffect(() => {
    for (const m of msgs) if ((m.type === 'audio' || m.type === 'image') && m.media_id && !m.media_path && !mediaAsked.current.has(m.id)) fetchMedia(m.id)
  }, [msgs])

  function audioBubble(m: WaMessage) {
    const src = m.media_path && links[m.media_path]
    if (src) return <audio className="bubble-audio" controls preload="metadata" src={src} aria-label={m.direction === 'in' ? 'Áudio do cliente' : 'Áudio enviado'} />
    if (mediaErrors[m.id]) return <>
      <div className="bubble-text">[áudio]</div>
      <div className="bubble-error">Não consegui carregar o áudio. {mediaErrors[m.id]} <button type="button" className="link" onClick={() => fetchMedia(m.id)}>Tentar de novo</button></div>
    </>
    return <div className="bubble-text">{m.media_id || m.media_path ? '🎤 Carregando áudio...' : m.body}</div>
  }

  function photoBubble(m: WaMessage) {
    const src = m.media_path && links[m.media_path]
    const caption = m.body?.replace(/^\[foto\]\s*/, '')
    if (src) return <>
      <a href={src} target="_blank" rel="noopener" title="Abrir a foto em tamanho real"><img className="bubble-photo" src={src} alt={m.direction === 'in' ? 'Foto do cliente' : 'Foto enviada'} onLoad={() => endRef.current?.scrollIntoView({ block: 'end' })} /></a>
      {caption && <div className="bubble-text">{caption}</div>}
    </>
    if (mediaErrors[m.id]) return <>
      <div className="bubble-text">{m.body}</div>
      <div className="bubble-error">Não consegui carregar a foto. {mediaErrors[m.id]} <button type="button" className="link" onClick={() => fetchMedia(m.id)}>Tentar de novo</button></div>
    </>
    return <div className="bubble-text">{m.media_id || m.media_path ? `📷 Carregando foto... ${caption ?? ''}` : m.body}</div>
  }

  function addPhotos(files: File[]) {
    const imgs = files.filter(f => f.type.startsWith('image/'))
    if (imgs.length < files.length) toast('Só dá para enviar fotos por aqui.', 'error')
    const fit = imgs.slice(0, MAX_PHOTOS - photos.length)
    if (fit.length < imgs.length) toast(`Envie até ${MAX_PHOTOS} fotos por vez.`, 'error')
    if (fit.length) setPhotos([...photos, ...fit.map(file => ({ file, url: URL.createObjectURL(file) }))])
  }
  function removePhoto(p: Photo) {
    URL.revokeObjectURL(p.url)
    setPhotos(list => list.filter(x => x !== p))
  }
  function onPaste(e: ClipboardEvent) {
    const files = [...e.clipboardData.files]
    if (files.length && !busy) { e.preventDefault(); addPhotos(files) }
  }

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
    let msg = text.trim()
    if (!c || busy || (!msg && !photos.length)) return
    setBusy(true)
    try {
      // o texto vai como legenda da primeira foto; se for longo demais para legenda, vai antes, sozinho
      if (msg && (!photos.length || msg.length > CAPTION_MAX)) {
        await waCall('send', { conversation_id: c.id, text: msg }); msg = ''; setText('')
      }
      // cada foto enviada sai da fila: se uma falhar, só as que faltam continuam aqui
      for (const p of photos) {
        await sendPhoto(c.id, p.file, msg)
        if (msg) { msg = ''; setText('') }
        removePhoto(p)
      }
    } catch (err) { toast((err as Error).message, 'error') }
    await load()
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
  const closed = c.mode === 'robo' && (c.stage === 'perdido' || c.stage === 'concluido')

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

      <div className={`chat-layout${tab === 'pedido' ? ' with-order' : ''}`}>
        <div className="chat">
          <div className="chat-mode">{closed ? `✔️ Atendimento encerrado (${c.stage === 'perdido' ? 'Perdido' : 'Concluído'}). Se o cliente escrever de novo, o robô atende.`
            : c.mode === 'robo' ? '🤖 O robô está respondendo este cliente.' : '👤 Você está atendendo. O robô não responde até você devolver.'}</div>
          <div className="chat-msgs">
            {msgs.length === 0 && <p className="muted center">Sem mensagens.</p>}
            {msgs.map(m => (
              <div key={m.id} className={`bubble ${m.direction === 'in' ? 'in' : m.author === 'robo' ? 'bot' : 'out'}`}>
                {m.direction === 'out' && <div className="bubble-author">{m.author === 'robo' ? 'Robô' : 'Você'}</div>}
                {m.type === 'audio' ? audioBubble(m) : m.type === 'image' || m.media_path ? photoBubble(m) : <div className="bubble-text">{m.body}</div>}
                <div className="bubble-meta">{fmtDateTime(m.created_at)}{m.direction === 'out' && m.status ? ` · ${STATUS_ICON[m.status] ?? m.status}` : ''}</div>
                {m.error && <div className="bubble-error">{m.error}</div>}
              </div>
            ))}
            <div ref={endRef} />
          </div>
          {recording ? (
            <AudioRecorder key={c.id} conversationId={c.id} onClose={() => setRecording(false)} onSent={() => load()} />
          ) : open ? (
            <form className="chat-compose" onSubmit={send}>
              {photos.length > 0 && <div className="chat-photos">
                {photos.map(p => (
                  <div key={p.url}><img src={p.url} alt={p.file.name} />
                    <button type="button" disabled={busy} onClick={() => removePhoto(p)} aria-label={`Tirar ${p.file.name}`}>×</button></div>
                ))}
              </div>}
              <input ref={fileRef} type="file" accept="image/*" multiple hidden aria-label="Escolher fotos"
                onChange={e => { addPhotos([...(e.target.files ?? [])]); e.target.value = '' }} />
              <button type="button" className="btn btn-outline" disabled={busy} onClick={() => fileRef.current?.click()} title="Escolher fotos (ou cole com Ctrl+V na mensagem)">📷 Foto</button>
              <button type="button" className="btn btn-outline" disabled={busy || photos.length > 0} onClick={() => setRecording(true)} title={photos.length ? 'Envie as fotos antes de gravar' : 'Gravar um áudio para o cliente'}>🎤 Áudio</button>
              <textarea rows={2} placeholder={photos.length ? 'Legenda (opcional)...' : 'Escreva sua resposta...'} value={text} readOnly={busy} onChange={e => setText(e.target.value)} onPaste={onPaste}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(e) } }} />
              <button className="btn btn-primary" disabled={busy || (!text.trim() && !photos.length)}>{busy ? 'Enviando...' : 'Enviar'}</button>
            </form>
          ) : (
            <div className="alert error" style={{ margin: 12 }}>Passaram mais de 24h desde a última mensagem do cliente. Pela regra do WhatsApp, você só pode responder por aqui quando ele mandar mensagem de novo. Use "Abrir no WhatsApp" se precisar falar com ele.</div>
          )}
        </div>

        <aside>
          <div className="conv-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'cliente'} onClick={() => setTab('cliente')}>Cliente</button>
            <button type="button" role="tab" aria-selected={tab === 'pedido'} onClick={() => setTab('pedido')}>🛒 Pedido{orders.length > 0 ? ` (${orders.length})` : ''}</button>
          </div>
          {/* continua montada ao trocar de aba, para não perder o que já foi preenchido */}
          <div hidden={tab !== 'pedido'}><ConversaPedido key={c.id} conv={c} open={open} orders={orders} onChanged={() => load()} /></div>
          <div hidden={tab !== 'cliente'}>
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
              <Link className="btn btn-outline" to="/gestor/orcamentos/novo">Novo orçamento</Link>
            </div>}
          </fieldset>
          <fieldset className="panel"><legend>Anotações</legend>
            <textarea rows={5} value={notes} onChange={e => setNotes(e.target.value)} placeholder="O que o cliente quer, combinados..." />
            <button className="btn btn-outline" style={{ marginTop: 8 }} disabled={notes === (c.notes ?? '')} onClick={() => patch({ notes: notes.trim() || null }, 'Anotações salvas.')}>Salvar anotações</button>
          </fieldset>
          </div>
        </aside>
      </div>
    </section>
  )
}
