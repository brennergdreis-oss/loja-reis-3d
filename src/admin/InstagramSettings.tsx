import { useEffect, useState } from 'react'
import { supabase, friendlyError } from '../lib/supabase'
import { igCall, igStatus, type IgStatus } from '../lib/instagram'
import { fmtDate, fmtDateTime } from '../lib/labels'
import { useToast } from '../components/Toast'
import { invalidateStoreSettings } from '../lib/useStoreSettings'

export default function InstagramSettings() {
  const toast = useToast()
  const [st, setSt] = useState<IgStatus | null>(null)
  const [token, setToken] = useState('')
  const [igId, setIgId] = useState('17841424661600606') // ID da conta @reis.impressao3d mostrado no painel da Meta
  const [show, setShow] = useState(true)
  const [busy, setBusy] = useState(false)

  async function load() {
    try { setSt(await igStatus()) } catch (e) { toast(friendlyError(e), 'error') }
    const { data } = await supabase.from('store_settings').select('show_instagram').eq('id', 1).single()
    if (data) setShow(data.show_instagram)
  }
  useEffect(() => { load() }, [])

  async function connect() {
    if (!token.trim()) return
    setBusy(true)
    const { error } = await supabase.from('instagram_settings').update({ access_token: token.trim(), ig_user_id: igId.replace(/\D/g, '') || null, token_expires_at: null, last_error: null }).eq('id', 1)
    if (error) { setBusy(false); return toast(friendlyError(error), 'error') }
    try { const r = await igCall<{ username: string; posts: number }>('sync'); toast(`Instagram @${r.username} conectado. ${r.posts} posts sincronizados.`); setToken('') }
    catch (e) { toast((e as Error).message, 'error') }
    setBusy(false); load()
  }
  async function sync() {
    setBusy(true)
    try { const r = await igCall<{ posts: number }>('sync'); toast(`${r.posts} posts sincronizados.`) } catch (e) { toast((e as Error).message, 'error') }
    setBusy(false); load()
  }
  async function disconnect() {
    if (!confirm('Desconectar o Instagram? Os posts somem da loja e a publicação pelo Gestor para de funcionar.')) return
    const a = await supabase.from('instagram_settings').update({ access_token: null, token_expires_at: null, username: null, ig_user_id: null }).eq('id', 1)
    const b = await supabase.from('instagram_posts').delete().neq('id', '')
    if (a.error || b.error) return toast(friendlyError(a.error ?? b.error), 'error')
    toast('Instagram desconectado.'); load()
  }
  async function toggleShow(v: boolean) {
    setShow(v)
    const { error } = await supabase.from('store_settings').update({ show_instagram: v }).eq('id', 1)
    if (error) { setShow(!v); return toast(friendlyError(error), 'error') }
    invalidateStoreSettings()
  }

  return (
    <fieldset className="panel"><legend>Instagram</legend>
      {st?.connected ? (
        <>
          <div className="kv"><span>Conta</span>@{st.username || '(sincronize para ver)'}</div>
          <div className="kv"><span>Última sincronização</span>{st.last_sync_at ? fmtDateTime(st.last_sync_at) : 'nunca'}</div>
          {st.token_expires_at && <div className="kv"><span>Token válido até</span>{fmtDate(st.token_expires_at)} (renovado automaticamente)</div>}
          {st.last_error && <div className="alert error">{st.last_error}</div>}
          <label className="check"><input type="checkbox" checked={show} onChange={e => toggleShow(e.target.checked)} /> Mostrar meus posts na loja</label>
          <div className="row-actions wrap">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={sync}>{busy ? 'Sincronizando...' : 'Sincronizar agora'}</button>
            <button type="button" className="btn btn-danger-outline" onClick={disconnect}>Desconectar</button>
          </div>
          <details style={{ marginTop: 10 }}><summary className="small">Trocar token</summary>
            <div className="inline-form" style={{ marginTop: 8 }}>
              <input type="password" placeholder="Novo token de acesso" value={token} onChange={e => setToken(e.target.value)} autoComplete="off" />
              <button type="button" className="btn btn-outline" disabled={busy || !token.trim()} onClick={connect}>Salvar</button>
            </div></details>
        </>
      ) : (
        <>
          <p className="muted small">Cole o token de acesso gerado no app da Meta. Funciona tanto o token do login do Facebook/usuário do sistema (começa com EAA) quanto o do login do Instagram (começa com IG). Ele fica guardado só no banco, visível apenas para administradores.</p>
          <label>ID da conta do Instagram (para token EAA)<input inputMode="numeric" value={igId} onChange={e => setIgId(e.target.value)} /></label>
          <div className="inline-form">
            <input type="password" placeholder="Token de acesso do Instagram" value={token} onChange={e => setToken(e.target.value)} autoComplete="off" />
            <button type="button" className="btn btn-primary" disabled={busy || !token.trim()} onClick={connect}>{busy ? 'Conectando...' : 'Conectar'}</button>
          </div>
          {st?.last_error && <div className="alert error">{st.last_error}</div>}
        </>
      )}
      <div className="kv"><span>Link do catálogo (Meta)</span><code className="small">{location.origin}/catalogo-meta.csv</code></div>
      <p className="muted small">Use esse link no Gerenciador de Comércio da Meta (Fontes de dados &gt; Feed de dados &gt; atualização agendada). Só produtos com foto e visíveis na loja entram.</p>
    </fieldset>
  )
}
