import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { FilamentV, PrintJob, PrintJobLine, PrinterSettings } from '../lib/types'
import { fmtDate, fmtDateTime } from '../lib/labels'
import { filamentName, fmtGrams } from '../lib/filaments'
import { loadPrinterSettings, printerCall } from '../lib/printers'
import { useToast } from '../components/Toast'

const JOB_STATUS: Record<PrintJob['status'], { label: string; cls: string }> = {
  concluida: { label: 'Concluída', cls: 'tag-green' }, falhou: { label: 'Falhou', cls: 'tag-red' },
  imprimindo: { label: 'Imprimindo', cls: 'tag-blue' }, outro: { label: 'Outro', cls: 'tag-muted' },
}

const toLocalInput = (iso: string | null) => {
  const d = iso ? new Date(iso) : new Date()
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return d.toISOString().slice(0, 16)
}

export default function Printers() {
  const toast = useToast()
  const [s, setS] = useState<PrinterSettings | null>(null)
  const [jobs, setJobs] = useState<PrintJob[] | null>(null)
  const [lines, setLines] = useState<PrintJobLine[]>([])
  const [filaments, setFilaments] = useState<FilamentV[]>([])
  const [busy, setBusy] = useState(false)
  const [connecting, setConnecting] = useState(false)

  async function load() {
    const [st, j, f] = await Promise.all([
      loadPrinterSettings(),
      supabase.from('print_jobs').select('*').order('started_at', { ascending: false, nullsFirst: false }).limit(100),
      supabase.from('filaments_v').select('*').order('brand').order('material').order('color'),
    ])
    if (j.error) { toast(friendlyError(j.error), 'error'); setJobs([]); return }
    setS(st); setJobs(j.data as PrintJob[]); if (!f.error) setFilaments(f.data as FilamentV[])
    const ids = (j.data as PrintJob[]).map(x => x.id)
    if (ids.length) {
      const l = await supabase.from('print_job_lines').select('*').in('job_id', ids).order('slot')
      if (!l.error) setLines(l.data as PrintJobLine[])
    } else setLines([])
  }
  useEffect(() => { load() }, [])

  async function sync() {
    setBusy(true)
    try {
      const r = await printerCall<{ fetched: number; pending: number }>('sync')
      toast(`Histórico atualizado (${r.fetched} impressões lidas).`)
    } catch (e) { toast((e as Error).message, 'error') }
    setBusy(false); load()
  }

  async function setSource(src: 'pedidos' | 'impressoras', from?: string) {
    if (src === 'pedidos' && !confirm('Voltar a baixar o estoque pelos pedidos? As baixas feitas pelas impressões serão desfeitas.')) return
    setBusy(true)
    const { error } = await supabase.rpc('set_stock_source', { p_source: src, p_count_from: from ? new Date(from).toISOString() : null })
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    toast(src === 'impressoras' ? 'Pronto: o estoque agora é baixado pelas impressões.' : 'Pronto: o estoque volta a ser baixado pelos pedidos.')
    load()
  }

  async function disconnect() {
    if (!confirm('Desconectar a conta Bambu? O histórico já lido continua salvo.')) return
    const { error } = await supabase.from('printer_settings').update({ bambu_token: null, bambu_connected_at: null }).eq('id', 1)
    if (error) return toast(friendlyError(error), 'error')
    toast('Conta Bambu desconectada.'); load()
  }

  async function chooseFilament(line: PrintJobLine, filamentId: string) {
    setBusy(true)
    const { data, error } = await supabase.rpc('set_print_line_filament', { p_line: line.id, p_filament: filamentId || null, p_remember: true })
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    toast(Number(data) > 1 ? `Filamento escolhido. Apliquei também em ${Number(data) - 1} outra(s) impressão(ões) com a mesma cor.` : 'Filamento escolhido.')
    load()
  }

  if (!jobs) return <p className="muted">Carregando...</p>
  const connected = !!s?.bambu_connected_at
  const fromPrinters = s?.stock_source === 'impressoras'
  const pending = lines.filter(l => !l.filament_id && l.grams > 0 && jobs.some(j => j.id === l.job_id && !j.ignored && (j.status === 'concluida' || j.status === 'falhou')))

  return (
    <section>
      <div className="page-head"><h1>Impressoras</h1>
        {connected && <button className="btn btn-primary" disabled={busy} onClick={sync}>{busy ? 'Atualizando...' : 'Atualizar agora'}</button>}</div>

      <div className="panel">
        <h3>Conta Bambu Lab (P2S e A1 Mini)</h3>
        {connected ? <>
          <p>Conectada{s?.bambu_email ? ` como ${s.bambu_email}` : ''} desde {fmtDate(s?.bambu_connected_at)}.
            {s?.last_sync_at ? ` Última leitura: ${fmtDateTime(s.last_sync_at)}.` : ''}</p>
          {s?.last_error && <div className="alert error">{s.last_error}</div>}
          <div className="row-actions wrap">
            <button className="btn btn-outline" onClick={() => setConnecting(true)}>Conectar de novo</button>
            <button className="btn btn-danger-outline" onClick={disconnect}>Desconectar</button>
          </div>
          <p className="muted small">O Gestor lê o histórico sozinho ao abrir (no máximo a cada 15 minutos). Só aparecem impressões enviadas pela nuvem da Bambu (Bambu Studio ou Bambu Handy); impressões em modo só rede local ou pelo cartão não aparecem.</p>
        </> : <>
          <p className="muted">Conecte a conta Bambu para o Gestor ler o que cada impressora imprimiu e quanto filamento de cada cor gastou.</p>
          <button className="btn btn-primary" onClick={() => setConnecting(true)}>Conectar conta Bambu</button>
        </>}
      </div>

      <div className="panel">
        <h3>Quem dá baixa no estoque</h3>
        {fromPrinters ? <>
          <p><strong>As impressões.</strong> Contando as que terminaram a partir de {fmtDateTime(s!.count_from!)}. Os pedidos só mostram uma estimativa.</p>
          <p className="muted small">Impressões da Anycubic Kobra X ainda não são lidas: lance o gasto dela em Filamentos → Ajustar → Registrar uso avulso.</p>
          <button className="btn btn-outline" disabled={busy} onClick={() => setSource('pedidos')}>Voltar a baixar pelos pedidos</button>
        </> : <SourceSwitch disabled={busy || !connected} onConfirm={from => setSource('impressoras', from)} />}
      </div>

      {pending.length > 0 && (
        <div className="panel warn">
          <strong>Cores sem filamento ligado ({pending.length})</strong>
          <p className="small">Escolha a qual filamento do estoque cada cor corresponde. O Gestor lembra a escolha para as próximas impressões com a mesma cor.</p>
        </div>
      )}

      <h2 className="section-title">Últimas impressões</h2>
      {jobs.length === 0 && <p className="empty">{connected ? 'Nenhuma impressão lida ainda. Clique em “Atualizar agora”.' : 'Conecte a conta Bambu para ver as impressões.'}</p>}
      <div className="admin-list">
        {jobs.map(j => {
          const jl = lines.filter(l => l.job_id === j.id)
          const factor = Number(j.planned_g) > 0 ? Number(j.used_g) / Number(j.planned_g) : 1
          return (
            <div key={j.id} className="admin-row column">
              <div className="row-top">
                {j.cover ? <img src={j.cover} alt="" className="thumb" loading="lazy" /> : null}
                <div className="grow">
                  <strong>{j.title || 'Sem nome'}</strong> <span className={`tag ${JOB_STATUS[j.status].cls}`} style={{ cursor: 'default' }}>{JOB_STATUS[j.status].label}</span>
                  {j.ignored && <span className="tag tag-muted" style={{ cursor: 'default', marginLeft: 6 }}>Só histórico</span>}
                  <div className="muted small">{j.printer_name ?? 'Impressora'} · {j.started_at ? fmtDateTime(j.started_at) : ''}
                    {' · '}{j.status === 'falhou' ? `gastou ~${fmtGrams(j.used_g)} de ${fmtGrams(j.planned_g)}` : fmtGrams(j.planned_g)}</div>
                </div>
              </div>
              {jl.length > 0 && <div className="print-lines">
                {jl.map(l => (
                  <div key={l.id} className="print-line">
                    <span className="swatch" style={{ background: /^[0-9A-F]{6}$/.test(l.color_hex) ? `#${l.color_hex}` : 'transparent' }} title={l.color_hex ? `#${l.color_hex}` : 'cor não informada'} />
                    <span className="small">{l.material || 'Material ?'} · {fmtGrams(Math.round(Number(l.grams) * factor * 100) / 100)}</span>
                    <select className="inline-select" disabled={busy} value={l.filament_id ?? ''} onChange={e => chooseFilament(l, e.target.value)}>
                      <option value="">{l.filament_id ? '—' : 'Escolher filamento...'}</option>
                      {filaments.filter(f => f.active || f.id === l.filament_id).map(f => <option key={f.id} value={f.id}>{filamentName(f)}</option>)}
                    </select>
                  </div>))}
              </div>}
            </div>)
        })}
      </div>
      {filaments.length === 0 && <p className="muted small">Cadastre seus filamentos em <Link to="/gestor/filamentos">Filamentos</Link> para ligar as cores das impressoras.</p>}

      {connecting && <BambuConnect initialEmail={s?.bambu_email ?? ''} onClose={() => setConnecting(false)} onDone={() => { setConnecting(false); toast('Conta Bambu conectada.'); sync() }} />}
    </section>
  )
}

function SourceSwitch({ disabled, onConfirm }: { disabled: boolean; onConfirm: (from: string) => void }) {
  const [from, setFrom] = useState(toLocalInput(null))
  return <>
    <p><strong>Os pedidos</strong> (pela ficha de filamento dos produtos).</p>
    <p className="muted small">Ao passar para as impressoras, o estoque cai pelo que foi impresso de verdade, falhas incluídas, e os pedidos deixam de baixar. Escolha a partir de quando contar: use o momento em que você conferiu o estoque, para nada ser descontado duas vezes.</p>
    <div className="inline-form" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
      <label>Contar impressões a partir de<input type="datetime-local" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <button className="btn btn-primary" disabled={disabled} onClick={() => onConfirm(from)}>Baixar pelas impressoras</button>
    </div>
    {disabled && <p className="muted small">Conecte a conta Bambu primeiro.</p>}
  </>
}

function BambuConnect({ initialEmail, onClose, onDone }: { initialEmail: string; onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState('')
  const [step, setStep] = useState<'login' | 'code'>('login')
  const [tfaKey, setTfaKey] = useState<string | undefined>()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null); setBusy(true)
    try {
      if (step === 'login') {
        const r = await printerCall<{ connected?: boolean; need?: 'code' | 'tfa'; tfaKey?: string }>('bambu-login', { email: email.trim(), password })
        if (r.connected) return onDone()
        setTfaKey(r.need === 'tfa' ? r.tfaKey : undefined); setStep('code'); setPassword('')
      } else {
        await printerCall('bambu-login', { email: email.trim(), code, tfaKey })
        onDone()
      }
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="modal narrow" onSubmit={submit}>
        <h2>Conectar conta Bambu</h2>
        {step === 'login' ? <>
          <label>E-mail da conta Bambu<input type="email" required value={email} onChange={e => setEmail(e.target.value)} autoComplete="username" /></label>
          <label>Senha da conta Bambu<input type="password" required value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" /></label>
          <p className="muted small">A senha não fica salva: é usada uma vez para a Bambu liberar o acesso ao histórico de impressões.</p>
        </> : <>
          <p>{tfaKey ? 'Digite o código do seu app autenticador.' : `A Bambu enviou um código para ${email}. Digite abaixo.`}</p>
          <label>Código<input inputMode="numeric" required value={code} onChange={e => setCode(e.target.value)} autoFocus autoComplete="one-time-code" /></label>
        </>}
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Conectando...' : step === 'login' ? 'Conectar' : 'Confirmar código'}</button>
        </div>
      </form>
    </div>
  )
}
