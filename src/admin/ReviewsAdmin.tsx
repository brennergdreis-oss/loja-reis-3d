import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { friendlyError, supabase } from '../lib/supabase'
import { ANSWER_LABEL, REVIEW_SELECT, approveReview, hideReview, reviewPhotoLinks, type Review } from '../lib/reviews'
import { waCall } from '../lib/whatsapp'
import { fmtDateTime } from '../lib/labels'
import { Stars } from '../components/Stars'
import { useToast } from '../components/Toast'

type Row = Review & { orders: { number: number; customers: { name: string } | null } | null }
type Tab = 'pendente' | 'aprovado' | 'oculto' | 'aguardando'
const TABS: { key: Tab; label: string }[] = [
  { key: 'pendente', label: 'Para aprovar' }, { key: 'aprovado', label: 'Na loja' }, { key: 'oculto', label: 'Não publicados' }, { key: 'aguardando', label: 'Esperando o cliente' },
]
const MIN_PUBLIC = 3   // igual em loja_depoimentos (migração 0039)

export default function ReviewsAdmin() {
  const toast = useToast()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [photos, setPhotos] = useState<Record<string, string>>({})
  const [tab, setTab] = useState<Tab>('pendente')
  const [busy, setBusy] = useState<string | null>(null)

  async function load() {
    const { data, error } = await supabase.from('reviews').select(`${REVIEW_SELECT}, orders(number, customers(name))`)
      .order('submitted_at', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false })
    if (error) { toast(friendlyError(error), 'error'); return setRows([]) }
    const list = data as unknown as Row[]
    setRows(list)
    setPhotos(await reviewPhotoLinks(list.flatMap(r => r.photo_path ? [r.photo_path] : [])))
  }
  useEffect(() => { load() }, [])

  async function decide(r: Row, approve: boolean) {
    setBusy(r.id)
    try { await (approve ? approveReview(r) : hideReview(r)); toast(approve ? 'Depoimento aprovado.' : 'Depoimento fora da loja.') }
    catch (e) { toast((e as Error).message, 'error') }
    setBusy(null); load()
  }

  const count = (t: Tab) => rows?.filter(r => r.status === t).length ?? 0
  const shown = rows?.filter(r => r.status === tab) ?? []
  const missing = MIN_PUBLIC - count('aprovado')

  return (
    <section>
      <div className="page-head"><h1>Pós-venda e depoimentos</h1></div>
      <PosVendaSettings />

      <div className="chips">{TABS.map(t => (
        <button key={t.key} className={`chip ${tab === t.key ? 'active' : ''}`} aria-pressed={tab === t.key} onClick={() => setTab(t.key)}>{t.label} ({count(t.key)})</button>))}</div>
      {rows && missing > 0 && <p className="muted small">Os depoimentos aparecem na loja a partir de {MIN_PUBLIC} aprovados. {missing === 1 ? 'Falta 1.' : `Faltam ${missing}.`}</p>}
      {!rows && <p className="muted">Carregando...</p>}
      {rows && !shown.length && <p className="empty">Nenhum depoimento aqui.</p>}
      <div className="admin-list">
        {shown.map(r => (
          <div key={r.id} className="admin-row review-row">
            {r.photo_path && photos[r.photo_path] && <a href={photos[r.photo_path]} target="_blank" rel="noopener"><img className="review-photo" src={photos[r.photo_path]} alt="Foto do cliente" /></a>}
            <div className="grow">
              <Link to={`/gestor/pedidos/${r.order_id}`}><strong>nº {r.orders?.number} · {r.orders?.customers?.name}</strong></Link>
              {r.submitted_at
                ? <>
                  <div><Stars value={r.rating ?? 0} /> <span className="muted small">{fmtDateTime(r.submitted_at)} · aparece como “{r.display_name}”</span></div>
                  {r.comment && <p className="review-text">{r.comment}</p>}
                  {!r.allow_publish && <p className="muted small">O cliente não autorizou a publicação. Só você vê este depoimento.</p>}
                </>
                : <div className="muted small">Link criado em {fmtDateTime(r.created_at)}{r.answer ? ` · ${ANSWER_LABEL[r.answer]}` : ' · sem resposta ainda'}</div>}
            </div>
            {r.submitted_at && <div className="row-actions wrap">
              {r.status !== 'aprovado' && r.allow_publish && <button className="btn btn-primary" disabled={busy === r.id} onClick={() => decide(r, true)}>Publicar na loja</button>}
              {r.status !== 'oculto' && <button className="btn btn-outline" disabled={busy === r.id} onClick={() => decide(r, false)}>{r.status === 'aprovado' ? 'Tirar da loja' : r.allow_publish ? 'Não publicar' : 'Marcar como lido'}</button>}
            </div>}
          </div>))}
      </div>
    </section>
  )
}

interface Config {
  pos_venda_enabled: boolean; pos_venda_hours: number; pos_venda_transit_days: number; pos_venda_audience: 'todos' | 'anuncio'
}
interface Meta { templates: Record<string, string>; access_token: string | null; followup_start_hour: number; followup_end_hour: number }
const HOURS = [[0, 'Na hora'], [3, '3 horas depois'], [24, '1 dia depois'], [48, '2 dias depois'], [72, '3 dias depois'], [168, '7 dias depois']] as const
const DAYS = [[0, 'Não perguntar'], [7, '7 dias'], [10, '10 dias'], [12, '12 dias'], [15, '15 dias'], [20, '20 dias'], [30, '30 dias']] as const
const TEMPLATE_TEXT: Record<string, string> = {
  APPROVED: '✅ Mensagem aprovada pela Meta.',
  PENDING: '⏳ Mensagem em análise pela Meta. Os envios começam sozinhos quando ela for aprovada.',
  REJECTED: '❌ A Meta recusou a mensagem. Avise o Claude para ajustar o texto.',
}

function PosVendaSettings() {
  const toast = useToast()
  const [c, setC] = useState<Config | null>(null)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    const { data, error } = await supabase.from('whatsapp_settings')
      .select('pos_venda_enabled, pos_venda_hours, pos_venda_transit_days, pos_venda_audience, templates, access_token, followup_start_hour, followup_end_hour').eq('id', 1).single()
    if (error) { toast(friendlyError(error), 'error'); return }
    const d = data as Config & Meta
    setC({ pos_venda_enabled: d.pos_venda_enabled, pos_venda_hours: d.pos_venda_hours, pos_venda_transit_days: d.pos_venda_transit_days, pos_venda_audience: d.pos_venda_audience })
    setMeta(d)
    return d
  }
  // Lê a situação do modelo na Meta (e o cria, se create): é a leitura que libera os envios depois da aprovação
  const syncTemplate = async (create: boolean) => { await waCall('templates', { create, only: 'pos_venda' }); await load() }
  useEffect(() => {
    load().then(d => { if (d?.pos_venda_enabled && d.access_token && d.templates.pos_venda !== 'APPROVED') syncTemplate(false).catch(() => { /* mostra o que já sabia */ }) })
  }, [])

  async function save() {
    if (!c) return
    setBusy(true)
    const { error } = await supabase.from('whatsapp_settings').update(c).eq('id', 1)
    if (error) { setBusy(false); return toast(friendlyError(error), 'error') }
    try {
      if (c.pos_venda_enabled && meta?.templates.pos_venda !== 'APPROVED') await syncTemplate(true)
      toast('Pós-venda salvo.')
    } catch (e) { toast(`Salvo, mas a mensagem não foi para a Meta: ${(e as Error).message}`, 'error') }
    setBusy(false); load()
  }

  if (!c || !meta) return null
  const st = meta.templates.pos_venda
  return (
    <fieldset className="panel"><legend>Pós-venda automático</legend>
      <label className="check"><input type="checkbox" checked={c.pos_venda_enabled} onChange={e => setC({ ...c, pos_venda_enabled: e.target.checked })} /> Perguntar ao cliente, no WhatsApp, se recebeu e se veio tudo certo</label>
      <div className="form-grid">
        <label>Depois de marcar “Entregue”<select value={c.pos_venda_hours} onChange={e => setC({ ...c, pos_venda_hours: Number(e.target.value) })}>
          {HOURS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Se ninguém marcar, perguntar com o pedido “Encaminhado” há<select value={c.pos_venda_transit_days} onChange={e => setC({ ...c, pos_venda_transit_days: Number(e.target.value) })}>
          {DAYS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Para quem<select value={c.pos_venda_audience} onChange={e => setC({ ...c, pos_venda_audience: e.target.value as Config['pos_venda_audience'] })}>
          <option value="todos">Todos os clientes</option>
          <option value="anuncio">Só quem veio de anúncio pago</option></select></label>
      </div>
      {c.pos_venda_enabled && st && <p className="small">{TEMPLATE_TEXT[st] ?? `Situação da mensagem na Meta: ${st}`}</p>}
      <p className="muted small">“Recebi, tudo certo!”: o robô agradece e manda o link do depoimento. “Ainda não recebi” ou “Tive um problema”: a conversa vem para você. Envia das {meta.followup_start_hour}h às {meta.followup_end_hour}h, uma vez por pedido. A Meta cobra alguns centavos por mensagem. Pedidos entregues antes de ligar não recebem; para esses, use “Enviar pós-venda agora” no pedido.</p>
      <button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? 'Salvando...' : 'Salvar'}</button>
    </fieldset>
  )
}
