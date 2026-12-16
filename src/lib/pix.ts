/**
 * Gera o "PIX Copia e Cola" (BR Code estático, padrão EMV do Banco Central).
 * O mesmo texto é usado para gerar o QR Code.
 */
function tlv(id: string, value: string): string {
  return id + String(value.length).padStart(2, '0') + value
}

export function crc16(payload: string): string {
  let crc = 0xffff
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8
    for (let j = 0; j < 8; j++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc.toString(16).toUpperCase().padStart(4, '0')
}

const clean = (s: string, max: number) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 .\-]/g, '').trim().slice(0, max)

/** Normaliza a chave: telefone vira +55..., CPF/CNPJ só dígitos, e-mail/aleatória inalteradas. */
export function normalizePixKey(key: string): string {
  const k = key.trim()
  if (k.includes('@') || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(k)) return k
  if (k.startsWith('+')) return '+' + k.replace(/\D/g, '')
  const d = k.replace(/\D/g, '')
  return d
}

export function pixPayload(opts: { key: string; name: string; city: string; amount?: number; txid?: string; message?: string }): string {
  const key = normalizePixKey(opts.key)
  const msg = opts.message ? clean(opts.message, 40) : ''
  const account = tlv('00', 'br.gov.bcb.pix') + tlv('01', key) + (msg ? tlv('02', msg) : '')
  const txid = (opts.txid ?? '***').replace(/[^A-Za-z0-9*]/g, '').slice(0, 25) || '***'
  let p = tlv('00', '01') + tlv('26', account) + tlv('52', '0000') + tlv('53', '986')
  if (opts.amount && opts.amount > 0) p += tlv('54', opts.amount.toFixed(2))
  p += tlv('58', 'BR') + tlv('59', clean(opts.name, 25) || 'RECEBEDOR') + tlv('60', clean(opts.city, 15) || 'BRASIL')
  p += tlv('62', tlv('05', txid))
  p += '6304'
  return p + crc16(p)
}
