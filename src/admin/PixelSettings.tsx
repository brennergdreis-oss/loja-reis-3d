import { useEffect, useState, type FormEvent } from 'react'
import { supabase, friendlyError } from '../lib/supabase'
import { useToast } from '../components/Toast'
import { invalidateStoreSettings } from '../lib/useStoreSettings'

/** Aceita só o número ou o código inteiro do pixel colado da Meta. */
function readId(text: string): string | null {
  const t = text.trim()
  if (/^[\d\s]+$/.test(t)) { const d = t.replace(/\s/g, ''); return /^\d{10,20}$/.test(d) ? d : null }
  return t.match(/fbq\(\s*['"]init['"]\s*,\s*['"](\d{10,20})['"]/)?.[1] ?? t.match(/[?&]id=(\d{10,20})\b/)?.[1] ?? null
}

/** Pixel da Meta: registra visita, produto visto, carrinho e compra do site para os anúncios. */
export default function PixelSettings() {
  const toast = useToast()
  const [saved, setSaved] = useState<string | null>(null)
  const [value, setValue] = useState('')
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    supabase.from('store_settings').select('meta_pixel_id').eq('id', 1).single().then(({ data, error }) => {
      if (error) return toast(friendlyError(error), 'error')
      const id = (data as { meta_pixel_id: string | null }).meta_pixel_id
      setSaved(id); setValue(id ?? ''); setReady(true)
    })
  }, [])

  async function save(e: FormEvent) {
    e.preventDefault()
    const id = value.trim() ? readId(value) : null
    if (value.trim() && !id) return toast('Não achei o ID do pixel. Ele tem só números, com cerca de 15 ou 16 dígitos.', 'error')
    setBusy(true)
    const { error } = await supabase.from('store_settings').update({ meta_pixel_id: id }).eq('id', 1)
    setBusy(false)
    if (error) return toast(friendlyError(error), 'error')
    invalidateStoreSettings()
    setSaved(id); setValue(id ?? '')
    toast(id ? 'Pixel salvo. O site já está registrando.' : 'Pixel desligado.')
  }

  if (!ready) return null
  return (
    <form className="panel" id="pixel" onSubmit={save}>
      <div className="page-head"><h2>Pixel da Meta</h2>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar pixel'}</button></div>
      <p className="muted small">
        Registra na Meta quem visita o site, vê um produto, põe no carrinho, começa a pagar e compra. A compra só conta quando o
        pagamento é confirmado. Nome, telefone e endereço do cliente não são enviados.
      </p>
      <label>ID do pixel {saved ? <span className="tag tag-green">ligado</span> : <span className="tag tag-red">falta</span>}
        <input value={value} autoComplete="off" placeholder="Cole aqui o ID (só números) ou o código inteiro" onChange={e => setValue(e.target.value)} />
      </label>
      <p className="muted small">O ID aparece no <a href="https://business.facebook.com/events_manager2" target="_blank" rel="noopener">Gerenciador de Eventos</a> da Meta. Para desligar o pixel, apague o campo e salve.</p>
    </form>
  )
}
