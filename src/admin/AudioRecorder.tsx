import { useEffect, useRef, useState } from 'react'
import { VOICE_MAX_SECONDS, createRecorder, micError, openMic, toWhatsAppAudio, type VoiceClip } from '../lib/audio'
import { sendVoice } from '../lib/whatsapp'
import { useToast } from '../components/Toast'

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** Barra de gravação do Atendimento: abre já gravando; depois dá para ouvir, descartar ou enviar. */
export function AudioRecorder({ conversationId, onClose, onSent }: { conversationId: string; onClose: () => void; onSent: () => Promise<void> }) {
  const toast = useToast()
  const [step, setStep] = useState<'abrindo' | 'gravando' | 'preparando' | 'pronto' | 'enviando'>('abrindo')
  const [seconds, setSeconds] = useState(0)
  const [clip, setClip] = useState<VoiceClip | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)

  useEffect(() => {
    let alive = true
    let stream: MediaStream | null = null
    let timer = 0
    let url = ''
    const release = () => { clearInterval(timer); stream?.getTracks().forEach(t => t.stop()) }
    ;(async () => {
      try {
        const mic = await openMic()
        if (!alive) { mic.getTracks().forEach(t => t.stop()); return }
        stream = mic
        const chunks: Blob[] = []
        const rec = createRecorder(mic)
        recorder.current = rec
        rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
        rec.onstop = async () => {
          release()
          if (!alive) return
          setStep('preparando')
          try {
            const c = await toWhatsAppAudio(new Blob(chunks, { type: rec.mimeType }))
            if (!alive) { URL.revokeObjectURL(c.url); return }
            url = c.url
            setClip(c); setStep('pronto')
          } catch (err) { if (alive) { toast((err as Error).message, 'error'); onClose() } }
        }
        rec.start()
        const started = Date.now()
        setStep('gravando')
        timer = window.setInterval(() => {
          const s = Math.floor((Date.now() - started) / 1000)
          setSeconds(Math.min(s, VOICE_MAX_SECONDS))
          if (s >= VOICE_MAX_SECONDS && rec.state === 'recording') rec.stop()
        }, 250)
      } catch (err) {
        release()
        if (alive) { toast(micError(err), 'error'); onClose() }
      }
    })()
    // sair da conversa ou descartar desliga o microfone
    return () => {
      alive = false
      if (recorder.current?.state === 'recording') recorder.current.stop()
      release()
      if (url) URL.revokeObjectURL(url)
    }
  }, [])

  async function send() {
    if (!clip) return
    setStep('enviando')
    try { await sendVoice(conversationId, clip) }
    catch (err) { toast((err as Error).message, 'error'); setStep('pronto'); return } // a gravação continua aqui para tentar de novo
    await onSent()
    onClose()
  }

  return (
    <div className="chat-compose chat-voice">
      <button type="button" className="btn btn-outline" disabled={step === 'enviando'} onClick={onClose}>Descartar</button>
      {clip
        ? <audio controls src={clip.url} aria-label="Ouvir antes de enviar" />
        : <div className="voice-status" role="status">{step === 'gravando' ? <><span className="rec-dot" />Gravando <span className="voice-time" aria-live="off">{clock(seconds)}</span></>
          : step === 'abrindo' ? 'Permita o uso do microfone...' : 'Preparando o áudio...'}</div>}
      {clip
        ? <button type="button" className="btn btn-primary" disabled={step === 'enviando'} onClick={send}>{step === 'enviando' ? 'Enviando...' : 'Enviar áudio'}</button>
        : <button type="button" className="btn btn-primary" disabled={step !== 'gravando'} onClick={() => recorder.current?.stop()}>Parar</button>}
    </div>
  )
}
