import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { uploadReviewPhoto } from '../lib/reviews'
import { useStoreSettings } from '../lib/useStoreSettings'

interface Info { ok: boolean; error?: string; pedido: number; nome: string; itens: string[]; enviado: boolean }
const RATINGS = ['Ruim', 'Regular', 'Bom', 'Muito bom', 'Excelente']

/** Formulário do depoimento (link enviado ao cliente no pós-venda). */
export default function ReviewPage() {
  const { token = '' } = useParams()
  const s = useStoreSettings()
  const [info, setInfo] = useState<Info | null>(null)
  const [rating, setRating] = useState(0)
  const [comment, setComment] = useState('')
  const [name, setName] = useState('')
  const [photo, setPhoto] = useState<{ file: File; url: string; path?: string } | null>(null)
  const [allow, setAllow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  useEffect(() => { document.title = `Seu depoimento | ${s.store_name}` }, [s])
  useEffect(() => {
    supabase.rpc('loja_depoimento', { p_token: token }).then(({ data, error }) => {
      const bad = error?.code === '22P02' ? 'Este link não é válido. Confira a mensagem que você recebeu.' : 'Não consegui abrir agora. Atualize a página.'
      const r = (error ? { ok: false, error: bad } : data) as Info
      setInfo(r)
      if (r.ok) setName(r.nome)
    })
  }, [token])
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url) }, [photo?.url])

  if (!info) return <p className="muted">Carregando...</p>
  if (!info.ok) return <div className="empty"><h1>Link não encontrado</h1><p>{info.error}</p><Link to="/" className="btn btn-primary">Ver catálogo</Link></div>
  if (done || info.enviado) {
    return (
      <div className="empty">
        <h1>Obrigado pelo depoimento! 🧡</h1>
        <p>Se você postar a peça no Instagram, marque <a href={`https://instagram.com/${s.instagram}`} target="_blank" rel="noopener">@{s.instagram}</a>.</p>
        <Link to="/" className="btn btn-primary">Voltar para a loja</Link>
      </div>
    )
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setErr(null)
    if (!rating) return setErr('Escolha de 1 a 5 estrelas.')
    if (!name.trim()) return setErr('Escreva o seu nome.')
    setBusy(true)
    try {
      let path = photo?.path ?? null
      if (photo && !path) {
        path = await uploadReviewPhoto(token, photo.file)
        setPhoto({ ...photo, path })   // se o envio falhar depois, não sobe a foto de novo
      }
      const { data, error } = await supabase.rpc('loja_depoimento_enviar', {
        p_token: token, p_nota: rating, p_comentario: comment, p_nome: name, p_foto: path, p_autoriza: allow,
      })
      if (error) throw new Error('Não consegui enviar agora. Tente de novo em instantes.')
      const r = data as { ok: boolean; error?: string }
      if (!r.ok) throw new Error(r.error)
      setDone(true); window.scrollTo(0, 0)
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <section className="info-page review-page">
      <header className="info-head">
        <span className="kicker">Pedido nº {info.pedido}</span>
        <h1>{info.nome}, conta como foi?</h1>
        <p>{info.itens.join(', ')}</p>
      </header>
      <form className="panel" onSubmit={submit}>
        <fieldset className="star-pick">
          <legend>Sua nota</legend>
          <div>
            {RATINGS.map((label, i) => (
              <label key={label} className={i < rating ? 'on' : ''} title={label}>
                <input type="radio" name="nota" value={i + 1} checked={rating === i + 1} onChange={() => { setRating(i + 1); setErr(null) }} aria-label={`${i + 1} de 5: ${label}`} />★
              </label>))}
            <span className="muted">{RATINGS[rating - 1] ?? 'Toque nas estrelas'}</span>
          </div>
        </fieldset>
        <label>O que você achou? (opcional)
          <textarea rows={4} maxLength={1000} value={comment} onChange={e => setComment(e.target.value)} placeholder="Acabamento, tamanho, entrega, a reação de quem ganhou..." /></label>
        <label>Foto da peça (opcional)
          <input type="file" accept="image/*" onChange={e => { const f = e.target.files?.[0]; setPhoto(f ? { file: f, url: URL.createObjectURL(f) } : null) }} /></label>
        {photo && <img className="review-preview" src={photo.url} alt="Foto escolhida" />}
        <label>Seu nome
          <input value={name} maxLength={40} autoComplete="given-name" onChange={e => setName(e.target.value)} /></label>
        <label className="check review-allow"><input type="checkbox" checked={allow} onChange={e => setAllow(e.target.checked)} />
          <span>Autorizo a {s.company_name} a publicar este depoimento, com o nome acima{photo ? ' e a foto' : ''}, no site e no Instagram da loja.</span></label>
        <p className="muted small">Sem a autorização, só a loja lê o que você escreveu. Para retirar depois, é só pedir pelo WhatsApp. <a href="/privacidade" target="_blank" rel="noopener">Privacidade</a></p>
        {err && <p className="alert error" role="alert">{err}</p>}
        <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Enviando...' : 'Enviar depoimento'}</button>
      </form>
    </section>
  )
}
