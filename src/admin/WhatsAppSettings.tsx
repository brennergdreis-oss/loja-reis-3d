import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import { waCall, formatWa, NOTICE_KIND, NOTICE_SELECT, NOTICE_STATUS, retryNotice, type WaNotice } from '../lib/whatsapp'
import { fmtDateTime } from '../lib/labels'
import { onlyDigits } from '../lib/format'
import { useToast } from '../components/Toast'
import WhatsAppProfile from './WhatsAppProfile'

interface Settings {
  access_token: string | null; phone_number_id: string | null; waba_id: string | null; app_id: string | null; app_secret: string | null
  verify_token: string; display_phone: string | null; verified_name: string | null; anthropic_api_key: string | null; ai_model: string
  bot_enabled: boolean; bot_instructions: string | null; handoff_message: string; last_webhook_at: string | null; last_error: string | null
  notify_customers: boolean; notify_stock: boolean; owner_phone: string | null; templates: Record<string, string>; templates_checked_at: string | null
  followup_start_hour: number; followup_end_hour: number
}
interface FollowUp { step: number; enabled: boolean; minutes: number; audience: 'anuncio_31' | 'todos'; message: string; message_active: string | null; message_other: string | null }
interface Step { step: string; ok: boolean; detail?: string }

const MODELS = [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (mais barato, recomendado)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (mais caprichado, ~20x o custo)' },
]

// Modelos de mensagem dos avisos (criados na Meta pelo botão abaixo; o texto fica em functions/_lib/notify.ts)
const TEMPLATE_LABEL: Record<string, string> = {
  pedido_em_producao: 'Cliente: pedido entrou em produção', pedido_pronto: 'Cliente: pedido pronto',
  pedido_saiu_entrega: 'Cliente: pedido saiu para entrega', lembrete_filamento: 'Você: filamento acabando',
  pos_venda: 'Cliente: pós-venda (já recebeu? veio certo?)',
}
const TEMPLATE_STATUS: Record<string, string> = {
  APPROVED: '✅ aprovado', PENDING: '⏳ em análise pela Meta', IN_APPEAL: '⏳ em recurso', REJECTED: '❌ recusado',
  PAUSED: '⏸ pausado pela Meta', DISABLED: '❌ desativado', LIMIT_EXCEEDED: '❌ limite da conta',
}
const toWaPhone = (v: string) => { const d = onlyDigits(v); return /^55\d{10,11}$/.test(d) ? d : /^\d{10,11}$/.test(d) ? `55${d}` : null }

const FOLLOWUP_DELAYS = [[30, '30 minutos'], [60, '1 hora'], [90, '1 hora e 30'], [120, '2 horas'], [180, '3 horas'], [300, '5 horas'], [480, '8 horas'], [720, '12 horas']] as const
const FOLLOWUP_NAME: Record<number, string> = { 1: 'Primeira mensagem', 2: 'Segunda mensagem', 3: 'Encerramento' }

const INSTR_TEMPLATE = `Prazo de produção:
Entrega / retirada:
Frete:
Cidade da loja:
Horário de atendimento:
Formas de pagamento: PIX
Encomendas personalizadas:
Outras informações: `

export default function WhatsAppSettings() {
  const toast = useToast()
  const [s, setS] = useState<Settings | null>(null)
  const [f, setF] = useState({ phone_number_id: '', waba_id: '', app_id: '', ai_model: 'claude-haiku-5-5', bot_enabled: true, bot_instructions: '', handoff_message: '',
    notify_customers: false, notify_stock: false, owner_phone: '',
    followup_start_hour: 8, followup_end_hour: 21 })
  const [notices, setNotices] = useState<WaNotice[]>([])
  const [followUps, setFollowUps] = useState<FollowUp[]>([])
  const [tplBusy, setTplBusy] = useState(false)
  const [secrets, setSecrets] = useState({ access_token: '', app_secret: '', anthropic_api_key: '' })
  const [busy, setBusy] = useState(false)
  const [steps, setSteps] = useState<Step[] | null>(null)
  const callback = `${window.location.origin}/api/whatsapp/webhook`

  async function load() {
    const { data, error } = await supabase.from('whatsapp_settings').select('*').eq('id', 1).single()
    if (error) return toast(friendlyError(error), 'error')
    const d = data as Settings
    setS(d)
    setF({ phone_number_id: d.phone_number_id ?? '', waba_id: d.waba_id ?? '', app_id: d.app_id ?? '', ai_model: d.ai_model,
      bot_enabled: d.bot_enabled, bot_instructions: d.bot_instructions ?? INSTR_TEMPLATE, handoff_message: d.handoff_message,
      notify_customers: d.notify_customers, notify_stock: d.notify_stock, owner_phone: d.owner_phone ? formatWa(d.owner_phone) : '',
      followup_start_hour: d.followup_start_hour, followup_end_hour: d.followup_end_hour })
    const fu = await supabase.from('wa_followup_steps').select('step, enabled, minutes, audience, message, message_active, message_other').order('step')
    if (fu.error) toast(friendlyError(fu.error), 'error')
    else setFollowUps(fu.data as FollowUp[])
    const n = await supabase.from('wa_notifications').select(NOTICE_SELECT).order('created_at', { ascending: false }).limit(15)
    if (!n.error) setNotices(n.data as WaNotice[])
  }

  async function templates(create: boolean) {
    setTplBusy(true)
    try {
      const r = await waCall<{ ok: boolean; created: string[]; error?: string }>('templates', { create })
      if (r.error) toast(r.error, 'error')
      else toast(create ? (r.created.length ? `${r.created.length} modelo(s) enviados para aprovação da Meta.` : 'Os modelos já existem na Meta.') : 'Situação dos modelos atualizada.')
    } catch (e) { toast((e as Error).message, 'error') }
    setTplBusy(false); load()
  }

  async function retry(n: WaNotice) {
    try { await retryNotice(n) } catch (e) { toast((e as Error).message, 'error') }
    load()
  }
  useEffect(() => { load() }, [])

  async function save(connect: boolean) {
    const owner = f.owner_phone.trim() ? toWaPhone(f.owner_phone) : null
    if (f.owner_phone.trim() && !owner) return toast('Número para os lembretes inválido. Use DDD + número, ex.: (31) 9XXXX-XXXX.', 'error')
    if (f.notify_stock && !owner) return toast('Informe o seu número para receber o lembrete de filamento.', 'error')
    if (followUps.some(x => !x.message.trim())) return toast('Escreva o texto de todas as mensagens para retomar a conversa.', 'error')
    const on = followUps.filter(x => x.enabled)
    if (on.some((x, i) => i > 0 && x.minutes <= on[i - 1].minutes)) return toast('Cada mensagem para retomar a conversa precisa de um prazo maior que o da anterior.', 'error')
    if (f.followup_start_hour >= f.followup_end_hour) return toast('No horário para retomar a conversa, o início precisa ser antes do fim.', 'error')
    setBusy(true); setSteps(null)
    const row: Record<string, unknown> = {
      notify_customers: f.notify_customers, notify_stock: f.notify_stock, owner_phone: owner,
      phone_number_id: onlyDigits(f.phone_number_id) || null, waba_id: onlyDigits(f.waba_id) || null, app_id: onlyDigits(f.app_id) || null,
      ai_model: f.ai_model, bot_enabled: f.bot_enabled, bot_instructions: f.bot_instructions.trim() || null,
      followup_start_hour: f.followup_start_hour, followup_end_hour: f.followup_end_hour,
      handoff_message: f.handoff_message.trim() || 'Vou chamar o Brenner para continuar seu atendimento.',
    }
    for (const [k, v] of Object.entries(secrets)) if (v.trim()) row[k] = v.trim()
    const { error } = await supabase.from('whatsapp_settings').update(row).eq('id', 1)
    if (error) { setBusy(false); return toast(friendlyError(error), 'error') }
    for (const { step, ...x } of followUps) {
      const r = await supabase.from('wa_followup_steps').update({ ...x, message: x.message.trim(), message_active: x.message_active?.trim() || null, message_other: x.message_other?.trim() || null }).eq('step', step)
      if (r.error) { setBusy(false); return toast(friendlyError(r.error), 'error') }
    }
    setSecrets({ access_token: '', app_secret: '', anthropic_api_key: '' })
    if (connect) {
      try {
        const r = await waCall<{ ok: boolean; steps: Step[]; error?: string }>('connect')
        setSteps(r.steps ?? [])
        if (r.error) toast(r.error, 'error')
        else toast(r.ok ? 'WhatsApp e robô conectados!' : 'Algumas etapas falharam. Veja abaixo.', r.ok ? undefined : 'error')
      } catch (e) { toast((e as Error).message, 'error') }
    } else toast('Configurações salvas.')
    setBusy(false); load()
  }

  if (!s) return <p className="muted">Carregando...</p>
  const setFollowUp = (step: number, v: Partial<FollowUp>) => setFollowUps(list => list.map(x => x.step === step ? { ...x, ...v } : x))
  const phone = onlyDigits(s.display_phone)
  const links = phone ? [
    { label: 'Bio do Instagram', text: 'Olá! Vim pelo Instagram.' },
    { label: 'Facebook', text: 'Olá! Vim pelo Facebook.' },
    { label: 'Site', text: 'Olá! Vim pelo site.' },
    { label: 'Indicação', text: 'Olá! Vim por indicação.' },
  ] : []

  return (
    <section>
      <Link to="/gestor/atendimento" className="back">← Atendimento</Link>
      <div className="page-head"><h1>WhatsApp e robô</h1></div>

      <fieldset className="panel"><legend>Situação</legend>
        <div className="kv"><span>Número</span>{s.display_phone ? `${s.display_phone}${s.verified_name ? ` (${s.verified_name})` : ''}` : 'não conectado'}</div>
        <div className="kv"><span>Última mensagem recebida</span>{s.last_webhook_at ? fmtDateTime(s.last_webhook_at) : 'nenhuma ainda'}</div>
        <div className="kv"><span>Robô</span>{s.bot_enabled ? (s.anthropic_api_key ? 'ligado' : 'falta a chave do Claude') : 'desligado (só atendimento humano)'}</div>
        {s.last_error && <div className="alert error">{s.last_error}</div>}
        {steps && <ul className="timeline" style={{ marginTop: 10 }}>
          {steps.map(st => <li key={st.step}>{st.ok ? '✅' : '❌'} <strong>{st.step}</strong>{st.detail ? `: ${st.detail}` : ''}</li>)}
        </ul>}
      </fieldset>

      <WhatsAppProfile connected={!!s.access_token && !!s.phone_number_id} />

      <fieldset className="panel"><legend>Conexão com a Meta (WhatsApp Business)</legend>
        <p className="muted small">Dados do app "Loja Reis 3D" no painel de desenvolvedores da Meta (WhatsApp &gt; Configuração da API). Os campos secretos ficam guardados só no banco e não aparecem de novo; deixe em branco para manter o que já está salvo.</p>
        <div className="form-grid">
          <label>ID do número de telefone<input inputMode="numeric" value={f.phone_number_id} onChange={e => setF({ ...f, phone_number_id: e.target.value })} /></label>
          <label>ID da conta do WhatsApp Business<input inputMode="numeric" value={f.waba_id} onChange={e => setF({ ...f, waba_id: e.target.value })} /></label>
          <label>ID do app<input inputMode="numeric" value={f.app_id} onChange={e => setF({ ...f, app_id: e.target.value })} /></label>
          <label>Chave secreta do app {s.app_secret ? '✓ salva' : ''}<input type="password" autoComplete="off" value={secrets.app_secret} onChange={e => setSecrets({ ...secrets, app_secret: e.target.value })} /></label>
        </div>
        <label>Token de acesso permanente (usuário do sistema) {s.access_token ? '✓ salvo' : ''}
          <input type="password" autoComplete="off" placeholder="EAA..." value={secrets.access_token} onChange={e => setSecrets({ ...secrets, access_token: e.target.value })} /></label>
        <div className="kv"><span>URL do webhook</span><code>{callback}</code></div>
        <div className="kv"><span>Token de verificação</span><code>{s.verify_token}</code></div>
      </fieldset>

      <fieldset className="panel"><legend>Robô (Claude)</legend>
        <label className="check"><input type="checkbox" checked={f.bot_enabled} onChange={e => setF({ ...f, bot_enabled: e.target.checked })} /> Robô responde os clientes automaticamente</label>
        <div className="form-grid">
          <label>Chave da API do Claude {s.anthropic_api_key ? '✓ salva' : ''}<input type="password" autoComplete="off" placeholder="sk-ant-..." value={secrets.anthropic_api_key} onChange={e => setSecrets({ ...secrets, anthropic_api_key: e.target.value })} /></label>
          <label>Modelo<select value={f.ai_model} onChange={e => setF({ ...f, ai_model: e.target.value })}>
            {MODELS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
        </div>
        <label>Informações da loja para o robô
          <span className="muted small" style={{ fontWeight: 400 }}>O robô já sabe todos os produtos, preços, medidas e links da loja. Escreva aqui o resto: prazos, entrega, frete, horários. O que não estiver aqui ele não inventa: passa para você.</span>
          <textarea rows={10} value={f.bot_instructions} onChange={e => setF({ ...f, bot_instructions: e.target.value })} /></label>
        <label>Mensagem quando passa para você
          <input value={f.handoff_message} onChange={e => setF({ ...f, handoff_message: e.target.value })} /></label>
      </fieldset>

      <fieldset className="panel"><legend>Retomar cliente sem resposta</legend>
        <p className="muted small">Mensagens automáticas para quem parou de responder o robô. O prazo conta desde a última resposta do robô. Escreva {'{nome}'} onde quiser o primeiro nome do cliente e {'{saudacao}'} para Bom dia, Boa tarde ou Boa noite, conforme o horário.</p>
        <div className="form-grid">
          <label>Enviar só a partir das<select value={f.followup_start_hour} onChange={e => setF({ ...f, followup_start_hour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{h}h</option>)}</select></label>
          <label>Até as<select value={f.followup_end_hour} onChange={e => setF({ ...f, followup_end_hour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, i) => i + 1).map(h => <option key={h} value={h}>{h}h</option>)}</select></label>
        </div>
        {followUps.map(x => <div key={x.step} role="group" aria-label={FOLLOWUP_NAME[x.step]}>
          <h4 style={{ margin: '14px 0 6px' }}>{FOLLOWUP_NAME[x.step]}</h4>
          <label className="check"><input type="checkbox" checked={x.enabled} onChange={e => setFollowUp(x.step, { enabled: e.target.checked })} /> Ligada</label>
          <div className="form-grid">
            <label>Sem resposta há<select value={x.minutes} onChange={e => setFollowUp(x.step, { minutes: Number(e.target.value) })}>
              {!FOLLOWUP_DELAYS.some(([m]) => m === x.minutes) && <option value={x.minutes}>{x.minutes} minutos</option>}
              {FOLLOWUP_DELAYS.map(([m, label]) => <option key={m} value={m}>{label}</option>)}</select></label>
            <label>Para quem<select value={x.audience} onChange={e => setFollowUp(x.step, { audience: e.target.value as FollowUp['audience'] })}>
              <option value="todos">Todos os clientes</option>
              <option value="anuncio_31">Só DDD 31 que veio de anúncio pago</option></select></label>
          </div>
          <label>Texto para quem só mandou a primeira mensagem<textarea rows={x.message.split('\n').length > 3 ? 6 : 3} maxLength={1000} value={x.message} onChange={e => setFollowUp(x.step, { message: e.target.value })} /></label>
          <label>Texto para quem só mandou a primeira mensagem e procura outra peça, sem ser caneca<textarea rows={3} maxLength={1000} placeholder="Em branco: usa o texto de cima" value={x.message_other ?? ''} onChange={e => setFollowUp(x.step, { message_other: e.target.value })} /></label>
          <label>Texto para quem parou no meio da conversa<textarea rows={3} maxLength={1000} placeholder="Em branco: usa o texto de cima" value={x.message_active ?? ''} onChange={e => setFollowUp(x.step, { message_active: e.target.value })} /></label>
        </div>)}
        <p className="muted small">A mesma mensagem não se repete para o mesmo cliente em 24 horas. Não vai para conversa que você assumiu ou encerrou, para quem já fez pedido nos últimos 7 dias, nem para quem se despediu. Fora do horário, espera a abertura, desde que não tenham passado 24h da última mensagem do cliente (limite do WhatsApp).</p>
        <p className="muted small">Todo dia às 8h, quem recebeu a última mensagem ligada, não respondeu e já passou das 24h vai para a etapa Perdido e o atendimento é encerrado, sem enviar nada. Se o cliente escrever de novo, a conversa reabre como Novo.</p>
      </fieldset>

      <fieldset className="panel"><legend>Avisos automáticos</legend>
        <p className="muted small">Mensagens enviadas pelo número do robô. Fora da conversa das últimas 24h, o WhatsApp só entrega com modelo aprovado pela Meta (cada aviso assim custa alguns centavos, cobrados pela Meta no cartão da conta). Se a pessoa falou com a loja nas últimas 24h, vai como mensagem comum, sem precisar de modelo.</p>
        <label className="check"><input type="checkbox" checked={f.notify_customers} onChange={e => setF({ ...f, notify_customers: e.target.checked })} /> Avisar o cliente quando o pedido entrar em produção, ficar pronto e sair para entrega</label>
        <p className="muted small" style={{ marginTop: 0 }}>Só para clientes com WhatsApp no cadastro e que aceitaram receber mensagens (dá para desligar em cada pedido). Pedidos do Mercado Livre e da Shopee não recebem.</p>
        <label className="check"><input type="checkbox" checked={f.notify_stock} onChange={e => setF({ ...f, notify_stock: e.target.checked })} /> Me lembrar no WhatsApp quando um filamento ficar abaixo do mínimo</label>
        <label>Seu WhatsApp para os lembretes<input inputMode="tel" placeholder="(31) 9XXXX-XXXX" value={f.owner_phone} onChange={e => setF({ ...f, owner_phone: e.target.value })} /></label>

        <h4 style={{ margin: '14px 0 6px' }}>Modelos de mensagem na Meta</h4>
        {Object.keys(TEMPLATE_LABEL).map(k => <div className="kv" key={k}><span>{TEMPLATE_LABEL[k]}</span>
          {s.templates?.[k] ? (TEMPLATE_STATUS[s.templates[k]] ?? s.templates[k]) : 'não criado'}</div>)}
        {s.templates_checked_at && <p className="muted small">Conferido em {fmtDateTime(s.templates_checked_at)}. A Meta costuma aprovar em minutos, às vezes em até 24h.</p>}
        <div className="row-actions wrap">
          <button className="btn btn-outline" disabled={tplBusy || !s.access_token} onClick={() => templates(true)}>{tplBusy ? 'Aguarde...' : 'Criar modelos na Meta'}</button>
          <button className="btn btn-outline" disabled={tplBusy || !s.access_token} onClick={() => templates(false)}>Atualizar situação</button>
        </div>

        {notices.length > 0 && <>
          <h4 style={{ margin: '14px 0 6px' }}>Últimos avisos</h4>
          <ul className="timeline">
            {notices.map(n => <li key={n.id}>
              <span className="muted small">{fmtDateTime(n.sent_at ?? n.created_at)}</span> {NOTICE_KIND[n.kind]}{n.to_wa ? ` para ${formatWa(n.to_wa)}` : ''}: <span className={`status ${NOTICE_STATUS[n.status].cls}`}>{NOTICE_STATUS[n.status].label}</span>
              {n.order_id && <> · <Link to={`/gestor/pedidos/${n.order_id}`}>ver pedido</Link></>}
              {n.error && <span className="muted small"> {n.error}</span>}
              {n.status === 'falhou' && <> <button className="link" onClick={() => retry(n)}>Tentar de novo</button></>}
            </li>)}
          </ul></>}
      </fieldset>

      <div className="row-actions wrap" style={{ marginBottom: 16 }}>
        <button className="btn btn-primary" disabled={busy} onClick={() => save(true)}>{busy ? 'Conectando...' : 'Salvar e conectar'}</button>
        <button className="btn btn-outline" disabled={busy} onClick={() => save(false)}>Só salvar</button>
      </div>

      {links.length > 0 && <fieldset className="panel"><legend>Links com origem</legend>
        <p className="muted small">Use estes links em cada lugar. A primeira mensagem já diz de onde o cliente veio e ele entra no Kanban com a origem certa. Anúncios de clique para WhatsApp da Meta são reconhecidos sozinhos.</p>
        {links.map(l => {
          const url = `https://wa.me/${phone}?text=${encodeURIComponent(l.text)}`
          return <div className="kv" key={l.label}><span>{l.label}</span>
            <span><code>{url}</code> <button className="link" onClick={() => { navigator.clipboard.writeText(url); toast('Link copiado.') }}>Copiar</button></span></div>
        })}
      </fieldset>}
    </section>
  )
}
