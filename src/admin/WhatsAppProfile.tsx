import { useEffect, useRef, useState } from 'react'
import { waCall } from '../lib/whatsapp'
import { useToast } from '../components/Toast'
import { supabase } from '../lib/supabase'

// Perfil comercial do número da loja no WhatsApp (o que o cliente vê ao tocar no nome da loja).
interface Profile { about?: string; description?: string; address?: string; email?: string; websites?: string[]; vertical?: string; profile_picture_url?: string }

const VERTICALS: [string, string][] = [
  ['RETAIL', 'Loja / varejo'], ['APPAREL', 'Roupas e acessórios'], ['ENTERTAIN', 'Entretenimento'], ['EVENT_PLAN', 'Eventos'],
  ['PROF_SERVICES', 'Serviços profissionais'], ['OTHER', 'Outro'],
]
const DEFAULTS = {
  about: 'Peças e presentes personalizados em impressão 3D',
  description: 'Reis Impressão 3D: decoração, presentes, enfeites de Natal, peças religiosas e encomendas personalizadas, impressos em 3D com acabamento caprichado. Compre pelo site ou fale com a gente aqui.',
  email: 'contato@reis3d.com.br', site1: 'https://reis3d.com.br', site2: 'https://www.instagram.com/reis.impressao3d', vertical: 'RETAIL',
}

/** Recorta no centro e reduz para 640x640 JPG (o WhatsApp mostra a foto redonda). */
function squareJpeg(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const side = Math.min(img.width, img.height)
      const c = document.createElement('canvas'); c.width = c.height = 640
      const ctx = c.getContext('2d')!
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 640, 640)
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 640, 640)
      URL.revokeObjectURL(img.src)
      resolve(c.toDataURL('image/jpeg', 0.9))
    }
    img.onerror = () => reject(new Error('Não consegui abrir a imagem.'))
    img.src = URL.createObjectURL(file)
  })
}

export default function WhatsAppProfile({ connected }: { connected: boolean }) {
  const toast = useToast()
  const [cur, setCur] = useState<Profile | null>(null)
  const [f, setF] = useState({ about: '', description: '', address: '', email: '', site1: '', site2: '', vertical: 'RETAIL' })
  const [photo, setPhoto] = useState<string | null>(null)
  const [fromIg, setFromIg] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const storeEmail = useRef(DEFAULTS.email)

  function fill(p: Profile) {
    setCur(p)
    const w = p.websites ?? []
    setF({
      about: p.about || DEFAULTS.about, description: p.description || DEFAULTS.description, address: p.address ?? '', email: p.email || storeEmail.current,
      site1: w[0] || DEFAULTS.site1, site2: w.length ? (w[1] ?? '') : DEFAULTS.site2,
      vertical: p.vertical && p.vertical !== 'UNDEFINED' ? p.vertical : DEFAULTS.vertical,
    })
  }

  useEffect(() => {
    if (!connected) return
    (async () => {
      const { data } = await supabase.from('store_settings').select('email').eq('id', 1).maybeSingle()
      if (data?.email) storeEmail.current = data.email
      const r = await waCall<{ ok: boolean; profile?: Profile; error?: string }>('profile', { action: 'get' })
      if (r.profile) fill(r.profile); else setErr(r.error ?? 'Não consegui ler o perfil.')
    })().catch(e => setErr((e as Error).message))
  }, [connected])

  async function pick(file: File | undefined) {
    if (!file) return
    try { setPhoto(await squareJpeg(file)); setFromIg(false) } catch (e) { toast((e as Error).message, 'error') }
  }

  async function save() {
    setBusy(true)
    try {
      const r = await waCall<{ ok: boolean; profile?: Profile; error?: string }>('profile', {
        action: 'save', about: f.about, description: f.description, address: f.address, email: f.email,
        websites: [f.site1, f.site2].map(s => s.trim()).filter(Boolean), vertical: f.vertical,
        photo: photo ?? undefined, photo_from_instagram: !photo && fromIg,
      })
      if (r.profile) { fill(r.profile); setPhoto(null); setFromIg(false); setErr(null); toast('Perfil do WhatsApp atualizado.') }
      else toast(r.error ?? 'Não consegui salvar.', 'error')
    } catch (e) { toast((e as Error).message, 'error') }
    setBusy(false)
  }

  if (!connected) return null
  return (
    <fieldset className="panel"><legend>Perfil comercial no WhatsApp</legend>
      <p className="muted small">É o que o cliente vê ao tocar no nome da loja no WhatsApp. Os campos vazios no WhatsApp vieram preenchidos com uma sugestão: confira e clique em "Salvar perfil".</p>
      {err && <div className="alert error">{err}</div>}
      {cur && <>
        <div className="row-actions" style={{ alignItems: 'center', gap: 12 }}>
          {(photo || cur.profile_picture_url) && <img src={photo ?? cur.profile_picture_url} alt="Foto do perfil" width={72} height={72} style={{ borderRadius: '50%', objectFit: 'cover' }} />}
          <label className="btn btn-outline">Escolher foto<input type="file" accept="image/jpeg,image/png" hidden onChange={e => pick(e.target.files?.[0])} /></label>
          <label className="check"><input type="checkbox" checked={fromIg} disabled={!!photo} onChange={e => setFromIg(e.target.checked)} /> Usar a foto do Instagram</label>
        </div>
        <label>Recado (aparece embaixo do nome, até 139 letras)<input maxLength={139} value={f.about} onChange={e => setF({ ...f, about: e.target.value })} /></label>
        <label>Descrição (até 512 letras)<textarea rows={4} maxLength={512} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></label>
        <div className="form-grid">
          <label>Categoria<select value={f.vertical} onChange={e => setF({ ...f, vertical: e.target.value })}>
            {VERTICALS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label>E-mail<input type="email" maxLength={128} placeholder="contato@..." value={f.email} onChange={e => setF({ ...f, email: e.target.value })} /></label>
          <label>Site<input maxLength={256} value={f.site1} onChange={e => setF({ ...f, site1: e.target.value })} /></label>
          <label>Segundo link (ex.: Instagram)<input maxLength={256} value={f.site2} onChange={e => setF({ ...f, site2: e.target.value })} /></label>
        </div>
        <label>Endereço (deixe em branco para não mostrar)<input maxLength={256} placeholder="Ex.: Belo Horizonte - MG" value={f.address} onChange={e => setF({ ...f, address: e.target.value })} /></label>
        <div className="row-actions"><button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? 'Salvando...' : 'Salvar perfil'}</button></div>
      </>}
      {!cur && !err && <p className="muted">Carregando o perfil...</p>}
    </fieldset>
  )
}
