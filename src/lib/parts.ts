import { supabase } from './supabase'
import type { PartStatus, PrintJob } from './types'

export const PART_STATUS: Record<PartStatus, { label: string; cls: string }> = {
  pendente: { label: 'Aguardando', cls: 'part-pendente' },
  imprimindo: { label: 'Imprimindo', cls: 'part-imprimindo' },
  pronta: { label: 'Pronta', cls: 'part-pronta' },
}

const DEFAULT_PRINTERS = ['Bambu Lab P2S', 'Bambu Lab A1 mini', 'Anycubic Kobra X']

/** Nomes das impressoras: os que já apareceram no histórico (como a Bambu chama) + a Kobra X. */
export async function loadPrinterNames(): Promise<string[]> {
  const { data } = await supabase.from('print_jobs').select('printer_name').not('printer_name', 'is', null).order('started_at', { ascending: false }).limit(200)
  const seen = new Map<string, string>()
  for (const r of (data ?? []) as { printer_name: string }[]) {
    const k = r.printer_name.trim().toLowerCase()
    if (k && !seen.has(k)) seen.set(k, r.printer_name.trim())
  }
  const names = [...seen.values()]
  if (!names.some(n => /kobra/i.test(n))) names.push('Anycubic Kobra X')
  return names.length > 1 ? names : DEFAULT_PRINTERS
}

export type JobOption = Pick<PrintJob, 'id' | 'title' | 'printer_name' | 'status' | 'started_at'>
/** Impressões que podem ser ligadas a uma parte: em andamento, a confirmar ou concluídas nos últimos 3 dias. */
export async function loadLinkableJobs(): Promise<JobOption[]> {
  const since = new Date(Date.now() - 3 * 86400_000).toISOString()
  const { data } = await supabase.from('print_jobs').select('id, title, printer_name, status, started_at')
    .in('status', ['imprimindo', 'a_confirmar', 'concluida']).gte('started_at', since)
    .order('started_at', { ascending: false }).limit(40)
  return (data ?? []) as JobOption[]
}

export const fmtQty = (n: number | string) => String(Number(n)).replace('.', ',')
