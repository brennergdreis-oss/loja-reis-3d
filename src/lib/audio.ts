// Gravação de áudio no Gestor. O WhatsApp só mostra como "mensagem de voz" o OGG/Opus mono, e o Chrome
// grava em WebM: aqui o áudio troca de embalagem no próprio navegador, sem passar por outro servidor.

export interface VoiceClip { blob: Blob; ext: 'ogg' | 'm4a'; url: string }

/** Tempo máximo de gravação. */
export const VOICE_MAX_SECONDS = 5 * 60
// 24 kbps é qualidade de voz boa e deixa ~2min30 abaixo de 512 KB (acima disso o cliente precisa baixar antes de ouvir)
const VOICE_BITRATE = 24_000
const RECORD_TYPES = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4']

export function micError(e: unknown): string {
  switch ((e as DOMException)?.name) {
    case 'NotAllowedError': return 'O navegador bloqueou o microfone. Clique no cadeado ao lado do endereço do site, permita o microfone e tente de novo.'
    case 'NotFoundError': return 'Não encontrei um microfone neste aparelho. Conecte um e tente de novo.'
    case 'NotReadableError': return 'O microfone está sendo usado por outro programa. Feche-o e tente de novo.'
    default: return 'Não consegui usar o microfone neste navegador.'
  }
}

export function openMic(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return Promise.reject(new Error('sem suporte'))
  return navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
}

export function createRecorder(stream: MediaStream): MediaRecorder {
  const mimeType = RECORD_TYPES.find(t => MediaRecorder.isTypeSupported(t))
  return new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: VOICE_BITRATE })
}

/** Deixa a gravação no formato que o WhatsApp aceita: OGG/Opus mono ou, se o navegador não conseguir, M4A. */
export async function toWhatsAppAudio(recorded: Blob): Promise<VoiceClip> {
  const { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, OggOutputFormat, Output, Quality } = await import('mediabunny')
  const isOpus = recorded.type.includes('opus')
  for (const ext of ['ogg', 'm4a'] as const) {
    const input = new Input({ source: new BlobSource(recorded), formats: ALL_FORMATS })
    const target = new BufferTarget()
    try {
      const conversion = await Conversion.init({
        input, output: new Output({ format: ext === 'ogg' ? new OggOutputFormat() : new Mp4OutputFormat(), target }), showWarnings: false,
        audio: { codec: ext === 'ogg' ? 'opus' : 'aac', numberOfChannels: 1, ...(ext === 'ogg' && !isOpus ? { quality: new Quality(VOICE_BITRATE) } : {}) },
      })
      if (!conversion.isValid) continue
      await conversion.execute()
      if (!target.buffer?.byteLength) continue
      const blob = new Blob([target.buffer], { type: ext === 'ogg' ? 'audio/ogg' : 'audio/mp4' })
      return { blob, ext, url: URL.createObjectURL(blob) }
    } catch { /* tenta o próximo formato */ } finally { input.dispose() }
  }
  throw new Error('Não consegui preparar o áudio. Grave de novo ou use o Chrome atualizado.')
}
