const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
export const money = (v: number | string | null | undefined) => brl.format(Number(v ?? 0))

export const onlyDigits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')

/** Normaliza telefone brasileiro para o formato do wa.me (55 + DDD + número). */
export function waNumber(phone: string | null | undefined): string {
  const d = onlyDigits(phone)
  if (!d) return ''
  return d.startsWith('55') && d.length >= 12 ? d : '55' + d
}

export function waLink(phone: string | null | undefined, text: string): string {
  return `https://wa.me/${waNumber(phone)}?text=${encodeURIComponent(text)}`
}

export function formatPhone(phone: string | null | undefined): string {
  let d = onlyDigits(phone)
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2)
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`
  return phone ?? ''
}

/** Converte texto digitado em número ("1.234,56" ou "1234.56"). */
export function parseNumber(input: string): number {
  const s = input.trim()
  if (!s) return 0
  const normalized = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s
  const n = Number(normalized)
  return Number.isFinite(n) ? n : NaN
}

export function normalizeSearch(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}
