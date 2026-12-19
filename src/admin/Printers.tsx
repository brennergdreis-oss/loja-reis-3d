import { useEffect, useState, type FormEvent } from 'react'
import { money, parseNumber } from '../lib/format'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import type { FilamentV, OrderPart, PrintJob, PrintJobLine, PrinterSettings } from '../lib/types'
import { fmtQty } from '../lib/parts'
import { fmtDate, fmtDateTime } from '../lib/labels'
import { filamentName, fmtGrams } from '../lib/filaments'
import { loadPrinterSettings, printerCall } from '../lib/printers'
import { useToast } from '../components/Toast'

const JOB_STATUS: Record<PrintJob['status'], { label: string; cls: string }> = {
  concluida: { label: 'Concluída', cls: 'tag-green' }, falhou: { label: 'Falhou', cls: 'tag-red' },
  imprimindo: { label: 'Imprimindo', cls: 'tag-blue' }, outro: { label: 'Outro', cls: 'tag-muted' },
  a_confirmar: { label: 'A confirmar', cls: 'tag-blue' },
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
  const [manual, setManual] = useState(false)
  const [linked, setLinked] = useState<LinkedPart[]>([])
  const [linking, setLinking] = useState<PrintJob | null>(null)
  const [costLinks, setCostLinks] = useState<CostLink[]>([])
  const [costs, setCosts] = useState<Record<string, number>>({})
  const [costFor, setCostFor] = useState<PrintJob | null>(null)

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
      const lp = await supabase.from('order_parts').select('*, orders(number, customers(name))').in('print_job_id', ids)
      if (!lp.error) setLinked(lp.data as unknown as LinkedPart[])
      const [cl, cc] = await Promise.all([
        supabase.from('order_print_jobs').select('id, order_id, print_job_id, label, orders(number, customers(name))').in('print_job_id', ids),
        supabase.from('print_job_costs').select('id, cost').in('id', ids),
      ])
      if (!cl.error) setCostLinks(cl.data as unknown as CostLink[])
      if (!cc.error) setCosts(Object.fromEntries((cc.data as { id: string; cost: number }[]).map(c => [c.id, Number(c.cost)])))
    } else { setLines([]); setLinked([]); setCostLinks([]); setCosts({}) }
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

  async function confirmJob(j: PrintJob, result: 'concluida' | 'falhou' | 'nao_impressa') {
    let pct: number | null = null
    if (result === 'falhou') {
      const v = prompt(`Quanto da peça "${j.title || 'sem nome'}" chegou a ser impresso? (0 a 100%)`, '50')
      if (v === null) return
      pct = parseNumber(v.replace('%', ''))
      if (!(pct >= 0 && pct <= 100)) return toast('Informe um número de 0 a 100.', 'error')
    }
    if (result === 'nao_impressa' && !confirm(`Apagar o envio "${j.title || 'sem nome'}"? Use quando a peça não chegou a ser impressa (ex.: enviada duas vezes).`)) return
    setBusy(true)
    const { error } = await supabase.rpc('confirm_slicer_job', { p_id: j.id, p_result: result, p_printed_pct: pct })
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    toast(result === 'nao_impressa' ? 'Envio apagado.' : 'Impressão confirmada.')
    load()
  }

  async function removeJob(j: PrintJob) {
    if (!confirm(`Excluir a impressão "${j.title || 'sem nome'}"? O filamento descontado por ela volta ao estoque.`)) return
    const { error } = await supabase.from('print_jobs').delete().eq('id', j.id)
    if (error) return toast(friendlyError(error), 'error')
    toast('Impressão excluída.'); load()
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
  const toConfirm = jobs.filter(j => j.status === 'a_confirmar')
  const connected = !!s?.bambu_connected_at
  const fromPrinters = s?.stock_source === 'impressoras'
  const pending = lines.filter(l => !l.filament_id && l.grams > 0 && jobs.some(j => j.id === l.job_id && !j.ignored && (j.status === 'concluida' || j.status === 'falhou')))

  return (
    <section>
      <div className="page-head"><h1>Impressoras</h1>
        <div className="row-actions wrap">
          <button className="btn btn-outline" onClick={() => setManual(true)}>+ Registrar impressão</button>
          {connected && <button className="btn btn-primary" disabled={busy} onClick={sync}>{busy ? 'Atualizando...' : 'Atualizar agora'}</button>}
        </div></div>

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
          <p className="muted small">A Anycubic Kobra X entra pelo programa do PC (envios a confirmar, abaixo) ou por “+ Registrar impressão”, com os gramas do AnycubicSlicerNext.</p>
          <button className="btn btn-outline" disabled={busy} onClick={() => setSource('pedidos')}>Voltar a baixar pelos pedidos</button>
        </> : <SourceSwitch disabled={busy || !connected} onConfirm={from => setSource('impressoras', from)} />}
      </div>

      <SlicerPanel settings={s} onChanged={load} />

      {toConfirm.length > 0 && (
        <div className="panel warn">
          <strong>Kobra X: confirme o que foi impresso ({toConfirm.length})</strong>
          <p className="small">O programa do PC mandou estes envios do AnycubicSlicerNext. Ligue cada cor a um filamento (só na primeira vez) e confirme.</p>
        </div>
      )}

      {pending.length > 0 && (
        <div className="panel warn">
          <strong>Cores sem filamento ligado ({pending.length})</strong>
          <p className="small">Escolha a qual filamento do estoque cada cor corresponde. O Gestor lembra a escolha para as próximas impressões com a mesma cor.</p>
        </div>
      )}

      <h2 className="section-title">Últimas impressões</h2>
      {jobs.length === 0 && <p className="empty">{connected ? 'Nenhuma impressão lida ainda. Clique em “Atualizar agora”.' : 'Conecte a conta Bambu para ver as impressões, ou registre uma impressão à mão.'}</p>}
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
                  {j.ignored && j.status !== 'a_confirmar' && <span className="tag tag-muted" style={{ cursor: 'default', marginLeft: 6 }}>Só histórico</span>}
                  {j.possible_duplicate && j.status === 'a_confirmar' && <span className="tag tag-red" style={{ cursor: 'default', marginLeft: 6 }} title="Mesma peça enviada de novo em menos de 30 minutos">Pode ser envio repetido</span>}
                  <div className="muted small">{j.printer_name ?? 'Impressora'} · {j.started_at ? fmtDateTime(j.started_at) : ''}
                    {' · '}{j.status === 'falhou' && j.source !== 'manual' ? `gastou ~${fmtGrams(j.used_g)} de ${fmtGrams(j.planned_g)}` : fmtGrams(j.status === 'a_confirmar' ? j.planned_g : j.used_g)}
                    {j.source === 'manual' ? ' · registrada à mão' : ''}{j.source === 'fatiador' ? ' · pelo fatiador' : ''}
                    {costs[j.id] !== undefined ? ` · custo ${money(costs[j.id])}` : ''}</div>
                </div>
                {(j.status === 'imprimindo' || j.status === 'a_confirmar') && <button className="btn btn-outline" onClick={() => setLinking(j)}>Ligar a pedido</button>}
                {(j.status === 'concluida' || j.status === 'falhou') && <button className="btn btn-outline" onClick={() => setCostFor(j)} title="Põe o custo desta impressão (inclusive falha) no lucro de um pedido">Custo para pedido</button>}
                {j.source === 'manual' && <button className="btn btn-danger-outline" onClick={() => removeJob(j)}>Excluir</button>}
                {j.status === 'a_confirmar' && <div className="row-actions wrap">
                  <button className="btn btn-primary" disabled={busy} onClick={() => confirmJob(j, 'concluida')}>Impressa</button>
                  <button className="btn btn-outline" disabled={busy} onClick={() => confirmJob(j, 'falhou')}>Falhou</button>
                  <button className="btn btn-danger-outline" disabled={busy} onClick={() => confirmJob(j, 'nao_impressa')}>Não imprimi</button>
                </div>}
              </div>
              {linked.some(p => p.print_job_id === j.id) && <div className="small job-parts">
                {linked.filter(p => p.print_job_id === j.id).map(p => (
                  <Link key={p.id} to={`/gestor/pedidos/${p.order_id}`} className="tag tag-blue">Pedido nº {p.orders?.number} · {p.orders?.customers?.name} · {p.item_name}: {p.name}{Number(p.quantity) > 1 ? ` (${fmtQty(p.job_qty ?? p.quantity)} un.)` : ''}</Link>))}
              </div>}
              {(j.status === 'concluida' || j.status === 'falhou') && costLinks.some(c => c.print_job_id === j.id) && <div className="small job-parts">
                {costLinks.filter(c => c.print_job_id === j.id).map(c => (
                  <Link key={c.id} to={`/gestor/pedidos/${c.order_id}`} className="tag tag-muted">Custo no pedido nº {c.orders?.number} · {c.orders?.customers?.name}{c.label ? ` · ${c.label}` : ''}</Link>))}
              </div>}
              {jl.length > 0 && <div className="print-lines">
                {jl.map(l => (
                  <div key={l.id} className="print-line">
                    <span className="swatch" style={{ background: /^[0-9A-F]{6}$/.test(l.color_hex) ? `#${l.color_hex}` : 'transparent' }} title={l.color_hex ? `#${l.color_hex}` : 'cor não informada'} />
                    <span className="small">{l.material || 'Material ?'} · {fmtGrams(Math.round(Number(l.grams) * (j.status === 'a_confirmar' ? 1 : factor) * 100) / 100)}</span>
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

      {costFor && <CostToOrderDialog job={costFor} already={costLinks.filter(c => c.print_job_id === costFor.id).map(c => c.order_id)}
        onClose={() => setCostFor(null)} onSaved={msg => { setCostFor(null); toast(msg); load() }} />}
      {linking && <LinkJobDialog job={linking} onClose={() => setLinking(null)} onSaved={msg => { setLinking(null); toast(msg); load() }} />}
      {manual && <ManualPrint filaments={filaments} onClose={() => setManual(false)} onSaved={msg => { setManual(false); toast(msg); load() }} />}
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

function ManualPrint({ filaments, onClose, onSaved }: { filaments: FilamentV[]; onClose: () => void; onSaved: (msg: string) => void }) {
  const [printer, setPrinter] = useState('Anycubic Kobra X')
  const [title, setTitle] = useState('')
  const [status, setStatus] = useState<'concluida' | 'falhou'>('concluida')
  const [when, setWhen] = useState(toLocalInput(null))
  const [rows, setRows] = useState([{ filament_id: '', grams: '' }])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = filaments.filter(f => f.active)

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    const lines = rows.map(r => ({ filament_id: r.filament_id, grams: Math.round(parseNumber(r.grams) * 100) / 100 }))
    if (lines.some(l => !l.filament_id || !(l.grams > 0))) return setError('Escolha o filamento e informe os gramas de cada cor.')
    setBusy(true)
    const { error } = await supabase.rpc('record_manual_print', { p: { printer_name: printer, title, status, ended_at: new Date(when).toISOString(), lines } })
    setBusy(false)
    if (error) return setError(friendlyError(error))
    onSaved('Impressão registrada.')
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="modal narrow" onSubmit={submit}>
        <h2>Registrar impressão</h2>
        {active.length === 0 ? <p className="muted">Cadastre os filamentos em <Link to="/gestor/filamentos">Filamentos</Link> primeiro.</p> : <>
          <div className="form-grid">
            <label>Impressora<input value={printer} onChange={e => setPrinter(e.target.value)} /></label>
            <label>Terminou em<input type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} /></label>
          </div>
          <label>O que foi impresso<input value={title} onChange={e => setTitle(e.target.value)} placeholder="Ex.: Papai Noel x4" /></label>
          <nav className="chips">
            <button type="button" className={`chip ${status === 'concluida' ? 'active' : ''}`} onClick={() => setStatus('concluida')}>Concluída</button>
            <button type="button" className={`chip ${status === 'falhou' ? 'active' : ''}`} onClick={() => setStatus('falhou')}>Falhou</button>
          </nav>
          <div className="fil-rows">
            {rows.map((r, i) => (
              <div key={i} className="fil-row">
                <label>Filamento<select value={r.filament_id} onChange={e => setRows(rows.map((x, j) => j === i ? { ...x, filament_id: e.target.value } : x))}>
                  <option value="">Escolha...</option>{active.map(f => <option key={f.id} value={f.id}>{filamentName(f)}</option>)}</select></label>
                <label>Gramas<input inputMode="decimal" value={r.grams} onChange={e => setRows(rows.map((x, j) => j === i ? { ...x, grams: e.target.value } : x))} /></label>
                <button type="button" className="btn btn-danger-outline" disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remover</button>
              </div>))}
          </div>
          <button type="button" className="btn btn-outline" style={{ marginTop: 8 }} onClick={() => setRows([...rows, { filament_id: '', grams: '' }])}>+ Outra cor</button>
          <p className="muted small">Use os gramas que o fatiador mostra, com a purga da troca de cor. Se falhou, informe quanto chegou a gastar.</p>
        </>}
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy || active.length === 0}>{busy ? 'Salvando...' : 'Registrar'}</button>
        </div>
      </form>
    </div>
  )
}

function SlicerPanel({ settings, onChanged }: { settings: PrinterSettings | null; onChanged: () => void }) {
  const toast = useToast()
  const [key, setKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function generate() {
    if (settings?.slicer_key_hash && !confirm('Gerar uma chave nova? A chave atual do programa do PC para de funcionar até você colar a nova.')) return
    setBusy(true)
    const { data, error } = await supabase.rpc('new_slicer_key')
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    setKey(String(data)); onChanged()
  }
  return (
    <div className="panel">
      <h3>Programa da Kobra X (no PC)</h3>
      <p className="small">O programa lê no seu PC os arquivos que o AnycubicSlicerNext cria ao enviar para a Kobra X (com os gramas de cada cor) e manda para cá todo dia às 22h. Você só confirma o que foi impresso.</p>
      <p className="muted small">{settings?.slicer_last_seen ? `Última comunicação do programa: ${fmtDateTime(settings.slicer_last_seen)}.` : settings?.slicer_key_hash ? 'Chave gerada. O programa ainda não se comunicou.' : 'Ainda não configurado.'}</p>
      {key ? <div className="alert" style={{ background: '#eff6ff' }}>
        <strong>Chave do programa</strong> (aparece só agora):<br />
        <code style={{ wordBreak: 'break-all' }}>{key}</code>
        <div className="row-actions wrap" style={{ marginTop: 8 }}>
          <button className="btn btn-outline" onClick={() => navigator.clipboard?.writeText(key).then(() => toast('Chave copiada.'))}>Copiar</button>
        </div>
      </div> : <button className="btn btn-outline" disabled={busy} onClick={generate}>{settings?.slicer_key_hash ? 'Gerar chave nova' : 'Gerar chave'}</button>}
    </div>
  )
}

type LinkedPart = OrderPart & { orders: { number: number; customers: { name: string } | null } | null }

/** Diz a qual parte de qual pedido esta impressão pertence (ex.: 3 bases do copo do pedido da Ana Paula). */
function LinkJobDialog({ job, onClose, onSaved }: { job: PrintJob; onClose: () => void; onSaved: (msg: string) => void }) {
  const [parts, setParts] = useState<LinkedPart[] | null>(null)
  const [partId, setPartId] = useState('')
  const [qty, setQty] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    supabase.from('order_parts').select('*, orders!inner(number, status, customers(name))')
      .neq('status', 'pronta').in('orders.status', ['aguardando', 'em_producao']).order('order_id').order('position')
      .then(({ data, error }) => {
        if (error) { setError(friendlyError(error)); setParts([]); return }
        const list = (data as unknown as LinkedPart[]).filter(p => !p.print_job_id || p.print_job_id === job.id)
        list.sort((a, b) => (a.orders?.number ?? 0) - (b.orders?.number ?? 0) || a.position - b.position)
        setParts(list)
      })
  }, [])

  const part = parts?.find(p => p.id === partId)
  const left = part ? Number(part.quantity) - Number(part.done_qty) : 0

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    if (!part) return setError('Escolha a parte do pedido.')
    const q = Number(part.quantity) > 1 ? parseNumber(qty) : left
    if (!(q > 0 && q <= left)) return setError(`Unidades nesta impressão: de 1 a ${fmtQty(left)}.`)
    setBusy(true)
    const { error } = await supabase.from('order_parts').update({ print_job_id: job.id, job_qty: q, printer_name: job.printer_name }).eq('id', part.id)
    setBusy(false)
    if (error) return setError(friendlyError(error))
    onSaved(`Ligada ao pedido nº ${part.orders?.number}: ${part.item_name} · ${part.name}. Quando a impressão terminar, a parte fica pronta sozinha.`)
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="modal narrow" onSubmit={submit}>
        <h2>Ligar a pedido</h2>
        <p className="muted small">{job.title || 'Sem nome'} · {job.printer_name ?? 'Impressora'}</p>
        {!parts ? <p className="muted">Carregando...</p> : parts.length === 0 ? <p className="muted">Nenhuma parte esperando impressão nos pedidos em aberto.</p> : <>
          <label>Parte do pedido
            <select value={partId} onChange={e => { setPartId(e.target.value); const p = parts.find(x => x.id === e.target.value); if (p) setQty(fmtQty(Number(p.quantity) - Number(p.done_qty))) }}>
              <option value="">Escolha...</option>
              {parts.map(p => <option key={p.id} value={p.id}>nº {p.orders?.number} · {p.orders?.customers?.name} · {p.item_name}: {p.name}{Number(p.quantity) > 1 ? ` (faltam ${fmtQty(Number(p.quantity) - Number(p.done_qty))})` : ''}</option>)}
            </select></label>
          {part && Number(part.quantity) > 1 && <label>Unidades nesta impressão<input inputMode="decimal" value={qty} onChange={e => setQty(e.target.value)} /></label>}
        </>}
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy || !part}>{busy ? 'Salvando...' : 'Ligar'}</button>
        </div>
      </form>
    </div>
  )
}

type CostLink = { id: string; order_id: string; print_job_id: string; label: string | null; orders: { number: number; customers: { name: string } | null } | null }

/** Põe o custo de uma impressão já terminada (ex.: uma falha) no lucro de um pedido. */
function CostToOrderDialog({ job, already, onClose, onSaved }: { job: PrintJob; already: string[]; onClose: () => void; onSaved: (msg: string) => void }) {
  const [orders, setOrders] = useState<{ id: string; number: number; customer_name: string; status: string }[] | null>(null)
  const [orderId, setOrderId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    supabase.from('orders_v').select('id, number, customer_name, status').order('created_at', { ascending: false }).limit(80)
      .then(({ data, error }) => {
        if (error) { setError(friendlyError(error)); setOrders([]); return }
        setOrders((data as { id: string; number: number; customer_name: string; status: string }[]).filter(o => !already.includes(o.id)))
      })
  }, [])
  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null)
    if (!orderId) return setError('Escolha o pedido.')
    setBusy(true)
    const { error } = await supabase.from('order_print_jobs').insert({ order_id: orderId, print_job_id: job.id })
    setBusy(false)
    if (error) return setError(friendlyError(error))
    onSaved(`Custo ligado ao pedido nº ${orders?.find(o => o.id === orderId)?.number}.`)
  }
  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="modal narrow" onSubmit={submit}>
        <h2>Custo para pedido</h2>
        <p className="muted small">{job.title || 'Sem nome'} · {job.printer_name ?? 'Impressora'}{job.status === 'falhou' ? ' · falhou' : ''}</p>
        <p className="small">O filamento e o tempo desta impressão entram no lucro real do pedido escolhido. O andamento das partes não muda. Se ligar a mais de um pedido, o custo é dividido entre eles.</p>
        {!orders ? <p className="muted">Carregando...</p> : orders.length === 0 ? <p className="muted">Nenhum pedido para ligar.</p> :
          <label>Pedido
            <select value={orderId} onChange={e => setOrderId(e.target.value)}>
              <option value="">Escolha...</option>
              {orders.map(o => <option key={o.id} value={o.id}>nº {o.number} · {o.customer_name}</option>)}
            </select></label>}
        {error && <div className="alert error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy || !orderId}>{busy ? 'Salvando...' : 'Ligar'}</button>
        </div>
      </form>
    </div>
  )
}
