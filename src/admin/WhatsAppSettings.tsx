import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import { waCall } from '../lib/whatsapp'
import { fmtDateTime } from '../lib/labels'
import { onlyDigits } from '../lib/format'
import { useToast } from '../components/Toast'

interface Settings {
  access_token: string | null; phone_number_id: string | null; waba_id: string | null; app_id: string | null; app_secret: string | null
  verify_token: string; display_phone: string | null; verified_name: string | null; anthropic_api_key: string | null; ai_model: string
  bot_enabled: boolean; bot_instructions: string | null; handoff_message: string; last_webhook_at: string | null; last_error: string | null
}
interface Step { step: string; ok: boolean; detail?: string }

const MODELS = [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (mais barato, recomendado)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (mais caprichado, ~20x o custo)' },
]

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
  const [f, setF] = useState({ phone_number_id: '', waba_id: '', app_id: '', ai_model: 'claude-haiku-5-5', bot_enabled: true, bot_instructions: '', handoff_message: '' })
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
      bot_enabled: d.bot_enabled, bot_instructions: d.bot_instructions ?? INSTR_TEMPLATE, handoff_message: d.handoff_message })
  }
  useEffect(() => { load() }, [])

  async function save(connect: boolean) {
    setBusy(true); setSteps(null)
    const row: Record<string, unknown> = {
      phone_number_id: onlyDigits(f.phone_number_id) || null, waba_id: onlyDigits(f.waba_id) || null, app_id: onlyDigits(f.app_id) || null,
      ai_model: f.ai_model, bot_enabled: f.bot_enabled, bot_instructions: f.bot_instructions.trim() || null,
      handoff_message: f.handoff_message.trim() || 'Vou chamar o Brenner para continuar seu atendimento.',
    }
    for (const [k, v] of Object.entries(secrets)) if (v.trim()) row[k] = v.trim()
    const { error } = await supabase.from('whatsapp_settings').update(row).eq('id', 1)
    if (error) { setBusy(false); return toast(friendlyError(error), 'error') }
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
