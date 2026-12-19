import { adminClient, json, HttpError, type Env } from '../../_lib/supa'
import { bambuCode, bambuLogin } from '../../_lib/bambu'

// POST /api/impressoras/bambu-login
//  { email, password }          -> entra ou pede código ({ need: 'code' | 'tfa', tfaKey? })
//  { email, code, tfaKey? }     -> confirma o código e guarda o token
// A senha da Bambu não é guardada: só o token de acesso, numa tabela que só o administrador lê.
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  try {
    const db = adminClient(env, request)
    const rows = await db.req('printer_settings?id=eq.1&select=id') as unknown[]
    if (!rows.length) throw new HttpError(403, 'Acesso negado. Entre como administrador.')
    const body = await request.json().catch(() => ({})) as { email?: string; password?: string; code?: string; tfaKey?: string }
    const email = (body.email ?? '').trim()
    if (!email) throw new HttpError(400, 'Informe o e-mail da conta Bambu.')
    let token: string
    if (body.code) {
      token = await bambuCode(email, body.code.replace(/\D/g, ''), body.tfaKey)
    } else {
      if (!body.password) throw new HttpError(400, 'Informe a senha da conta Bambu.')
      const res = await bambuLogin(email, body.password)
      if (!('token' in res)) return json({ ok: true, ...res })
      token = res.token
    }
    await db.req('printer_settings?id=eq.1', { method: 'PATCH', body: JSON.stringify({
      bambu_email: email, bambu_token: token, bambu_connected_at: new Date().toISOString(), last_error: null }) })
    return json({ ok: true, connected: true })
  } catch (e) {
    const err = e as HttpError
    return json({ ok: false, error: err.message }, err.status ?? 500)
  }
}
