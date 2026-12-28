import { useEffect, useState } from 'react'
import { supabase, friendlyError } from '../lib/supabase'
import { waLink } from '../lib/format'
import { useToast } from '../components/Toast'

interface Props {
  orderId: string; number: number; customerName: string; phone: string | null | undefined
  deliveryStatus: string; reloadKey: string; onChanged: () => void
}

/** Código de rastreio do pedido + link para o cliente acompanhar em /acompanhar. */
export function OrderTracking({ orderId, number, customerName, phone, deliveryStatus, reloadKey, onChanged }: Props) {
  const toast = useToast()
  const [saved, setSaved] = useState<{ code: string; url: string } | null>(null)
  const [code, setCode] = useState('')
  const [url, setUrl] = useState('')
  const [markOut, setMarkOut] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    supabase.from('orders').select('tracking_code, tracking_url').eq('id', orderId).single().then(({ data, error }) => {
      if (error) return
      const d = data as { tracking_code: string | null; tracking_url: string | null }
      const v = { code: d.tracking_code ?? '', url: d.tracking_url ?? '' }
      setSaved(v); setCode(v.code); setUrl(v.url)
    })
  }, [orderId, reloadKey])

  if (!saved) return null
  const page = `${window.location.origin}/acompanhar?n=${number}`
  const canMark = !['a_caminho', 'entregue'].includes(deliveryStatus)
  const dirty = code.trim().toUpperCase() !== saved.code || url.trim() !== saved.url

  async function save(e: React.FormEvent) {
    e.preventDefault()
    const c = code.trim().toUpperCase().replace(/\s+/g, '')
    const u = url.trim()
    if (c && c.length < 4) return toast('Código de rastreio muito curto.', 'error')
    if (u && !/^https:\/\/\S+$/.test(u)) return toast('O link precisa começar com https://', 'error')
    const patch: Record<string, string | null> = { tracking_code: c || null, tracking_url: c && u ? u : null }
    const mark = !!c && canMark && markOut
    if (mark) patch.delivery_status = 'a_caminho'
    setBusy(true)
    const { error } = await supabase.from('orders').update(patch).eq('id', orderId)
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    toast(c ? (mark ? 'Rastreio salvo e entrega marcada como Encaminhado.' : 'Código de rastreio salvo.') : 'Código de rastreio removido.')
    setSaved({ code: c, url: c && u ? u : '' }); setCode(c); setUrl(c && u ? u : '')
    onChanged()
  }

  async function copyPage() {
    try { await navigator.clipboard.writeText(page); toast('Link copiado.') } catch { toast(page) }
  }

  const msg = `Olá, ${customerName.split(' ')[0]}! Seu pedido nº ${number} da Reis Impressão 3D foi enviado. 📦\n\n` +
    (saved.code ? `Código de rastreio: *${saved.code}*\n` : '') +
    `Acompanhe aqui (use o número do pedido e o seu telefone): ${page}`

  return (
    <div className="panel">
      <h3>Rastreio e acompanhamento</h3>
      <form className="form-grid" onSubmit={save}>
        <label>Código de rastreio
          <input value={code} maxLength={60} placeholder="Ex.: AB123456789BR" onChange={e => setCode(e.target.value)} />
        </label>
        <label>Link do rastreio (opcional)
          <input value={url} maxLength={500} placeholder="https://... (sem link, usamos o Melhor Rastreio)" onChange={e => setUrl(e.target.value)} />
        </label>
        {code.trim() && canMark && (
          <label className="check" style={{ gridColumn: '1 / -1' }}><input type="checkbox" checked={markOut} onChange={e => setMarkOut(e.target.checked)} />
            Marcar a entrega como “Encaminhado” (o cliente recebe o aviso no WhatsApp, se os avisos estiverem ligados)</label>
        )}
        <div className="row-actions wrap" style={{ gridColumn: '1 / -1' }}>
          <button className="btn btn-primary" disabled={busy || !dirty}>Salvar rastreio</button>
        </div>
      </form>
      <p className="muted small" style={{ marginTop: 10 }}>
        O cliente acompanha em <a href={page} target="_blank" rel="noopener">{page.replace(/^https?:\/\//, '')}</a> com o número do pedido e o telefone cadastrado.
        {' '}<button type="button" className="link" onClick={copyPage}>Copiar link</button>
      </p>
      {phone && <a className="btn btn-whats" href={waLink(phone, msg)} target="_blank" rel="noopener">Mandar acompanhamento no WhatsApp</a>}
    </div>
  )
}
