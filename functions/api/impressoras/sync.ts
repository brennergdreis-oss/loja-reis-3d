import { adminClient, json, HttpError, type Env } from '../../_lib/supa'
import { bambuTasks, toJob } from '../../_lib/bambu'

interface S { bambu_token: string | null; count_from: string | null; last_sync_at: string | null }

// POST /api/impressoras/sync — lê o histórico de impressões da conta Bambu e grava no banco
// (o banco decide o que baixa do estoque: ingest_print_jobs).
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  let db: ReturnType<typeof adminClient> | null = null
  try {
    db = adminClient(env, request)
    const rows = await db.req('printer_settings?id=eq.1&select=bambu_token,count_from,last_sync_at') as S[]
    const s = rows[0]
    if (!s) throw new HttpError(403, 'Acesso negado. Entre como administrador.')
    if (!s.bambu_token) throw new HttpError(400, 'Conecte a conta Bambu primeiro.')
    // busca até um pouco antes da última sincronização (impressões que estavam em andamento)
    const ref = Math.min(...[s.last_sync_at, s.count_from].filter(Boolean).map(d => Date.parse(d!)), Date.now())
    const stopBefore = ref - 3 * 86400_000
    const tasks = await bambuTasks(s.bambu_token, stopBefore)
    const jobs = tasks.map(toJob)
    const res = await db.req('rpc/ingest_print_jobs', { method: 'POST', body: JSON.stringify({ p: jobs }) }) as { ended: number; pending: number }
    return json({ ok: true, fetched: jobs.length, ...res })
  } catch (e) {
    const err = e as HttpError
    if (db && err.status !== 401 && err.status !== 403) {
      try { await db.req('printer_settings?id=eq.1', { method: 'PATCH', body: JSON.stringify({ last_error: err.message }) }) } catch { /* ignora */ }
    }
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
