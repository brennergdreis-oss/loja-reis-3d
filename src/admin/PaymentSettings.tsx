import { useEffect, useState, type FormEvent } from 'react'
import { supabase, friendlyError } from '../lib/supabase'
import { fmtDateTime } from '../lib/labels'
import { useToast } from '../components/Toast'

interface Settings {
  checkout_enabled: boolean; mp_enabled: boolean; mp_access_token: string | null; mp_account: string | null
  pix_direct_enabled: boolean; statement: string; last_ok_at: string | null; last_error: string | null
}

/** Finalizar compra no site: Mercado Pago (link de pagamento com confirmação automática) e PIX direto. */
export default function PaymentSettings() {
  const toast = useToast()
  const [s, setS] = useState<Settings | null>(null)
  const [flags, setFlags] = useState({ checkout_enabled: true, mp_enabled: false, pix_direct_enabled: true })
  const [token, setToken] = useState('')
  const [statement, setStatement] = useState('')
  const [busy, setBusy] = useState(false)

  async function load() {
    const { data, error } = await supabase.from('payment_settings').select('*').eq('id', 1).single()
    if (error) return toast(friendlyError(error), 'error')
    const d = data as Settings
    setS(d)
    setFlags({ checkout_enabled: d.checkout_enabled, mp_enabled: d.mp_enabled, pix_direct_enabled: d.pix_direct_enabled })
    setStatement(d.statement)
  }
  useEffect(() => { load() }, [])

  async function save(e: FormEvent) {
    e.preventDefault()
    const t = token.trim()
    if (t && !/^(APP_USR|TEST)-[\w-]{20,}$/.test(t)) return toast('Esse não parece o Access Token do Mercado Pago (começa com APP_USR- ou TEST-).', 'error')
    if (flags.mp_enabled && !(t || s?.mp_access_token)) return toast('Cole o Access Token para ligar o Mercado Pago.', 'error')
    const desc = statement.trim().toUpperCase().replace(/[^A-Z0-9 ]/g, '').slice(0, 13)
    const row: Record<string, unknown> = { ...flags, statement: desc || 'REIS3D' }
    if (t) { row.mp_access_token = t; row.mp_account = null }
    setBusy(true)
    const { error } = await supabase.from('payment_settings').update(row).eq('id', 1)
    if (error) { setBusy(false); return toast(friendlyError(error), 'error') }
    setToken('')
    if (t) {
      const { data } = await supabase.rpc('mp_testar')
      const r = data as { ok: boolean; conta?: string; error?: string } | null
      if (r?.ok) toast(`Mercado Pago conectado: ${r.conta}`)
      else toast(r?.error ?? 'Não consegui conferir o token.', 'error')
    } else toast('Pagamento salvo.')
    setBusy(false)
    load()
  }

  async function test() {
    setBusy(true)
    const { data, error } = await supabase.rpc('mp_testar')
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    const r = data as { ok: boolean; conta?: string; error?: string }
    if (r.ok) toast(`Mercado Pago conectado: ${r.conta}`); else toast(r.error ?? 'Falhou.', 'error')
    load()
  }

  if (!s) return null
  const check = (k: keyof typeof flags, label: string) => (
    <label className="check"><input type="checkbox" checked={flags[k]} onChange={e => setFlags({ ...flags, [k]: e.target.checked })} /> {label}</label>)

  return (
    <form className="panel" onSubmit={save}>
      <div className="page-head"><h2>Pagamento no site (Mercado Pago)</h2>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar pagamento'}</button></div>
      <p className="muted small">
        O cliente finaliza a compra no site: informa os dados e o endereço, escolhe a entrega e paga por PIX, cartão (até 12x) ou boleto
        no Mercado Pago. O pedido aparece em Pedidos na hora e o pagamento entra sozinho em Recebimentos e no Caixa quando o Mercado Pago aprova.
        O status do pedido você continua mudando.
      </p>
      <div className="form-grid">
        <label>Access Token do Mercado Pago {s.mp_access_token
          ? <span className={`tag ${s.mp_access_token.startsWith('TEST-') ? 'tag-blue' : 'tag-green'}`}>{s.mp_access_token.startsWith('TEST-') ? 'teste' : 'salvo'}</span>
          : <span className="tag tag-red">falta</span>}
          <input type="password" autoComplete="off" placeholder={s.mp_access_token ? 'Cole um novo só para trocar' : 'APP_USR-...'} value={token} onChange={e => setToken(e.target.value)} />
        </label>
        <label>Nome na fatura do cartão (até 13 letras)<input maxLength={13} value={statement} onChange={e => setStatement(e.target.value)} /></label>
      </div>
      {s.mp_account && <p className="small">Conta conectada: <strong>{s.mp_account}</strong></p>}
      <div className="form-grid">
        {check('checkout_enabled', 'Mostrar "Finalizar compra" no carrinho')}
        {check('mp_enabled', 'Receber pelo Mercado Pago (PIX, cartão e boleto)')}
        {check('pix_direct_enabled', 'Oferecer também PIX direto na minha chave (sem taxa, eu confiro o comprovante)')}
      </div>
      <p className="muted small">
        Como pegar o token: entre em mercadopago.com.br/developers com a sua conta, abra "Suas integrações", crie uma aplicação
        (tipo Pagamentos online, produto Checkout Pro), vá em "Credenciais de produção" e copie o <b>Access Token</b> (começa com APP_USR-).
        Ele fica guardado só no banco da loja. Não precisa configurar aviso (webhook): o link já avisa o site sozinho.
      </p>
      {s.last_error && <p className="alert error small">Último erro: {s.last_error}</p>}
      {s.last_ok_at && <p className="muted small">Última comunicação certa com o Mercado Pago: {fmtDateTime(s.last_ok_at)}</p>}
      {s.mp_access_token && <button type="button" className="btn btn-outline" disabled={busy} onClick={test}>Testar conexão</button>}
    </form>
  )
}
