// Fotos e áudios que o cliente manda, abertos no Atendimento. Não precisa de banco: Supabase e Meta são simulados;
// a tela e a função /api/whatsapp/media são as de verdade. Rodar com o vite apontando para um Supabase local qualquer:
//   VITE_SUPABASE_URL=http://127.0.0.1:54321 VITE_SUPABASE_ANON_KEY=x npx vite --host 127.0.0.1
import { chromium } from 'playwright-core'
import { build } from 'esbuild'
import fs from 'node:fs'
const BASE = 'http://127.0.0.1:5173', SUPA = 'http://127.0.0.1:54321'
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const photo = fs.readFileSync('tests/e2e/foto.png')
const now = new Date().toISOString()
const conv = { id: 'c1', wa_id: '5521975550001', profile_name: 'Cliente Teste', customer_id: null, stage: 'em_atendimento', source: 'direto', source_detail: null, mode: 'humano', needs_human: false, unread: 0, last_message_at: now, last_customer_at: now, last_preview: '', notes: '', created_at: now, customers: null }
const msg = (id, type, body, media_id, extra = {}) => ({ id, conversation_id: 'c1', direction: 'in', author: 'cliente', type, body, status: null, error: null, created_at: now, media_id, media_path: null, ...extra })
const msgs = [
  msg('m1', 'image', '[foto] emblema da academia', '111'), msg('m2', 'image', '[foto]', '222'), msg('m3', 'image', '[foto]', 'vencida'),
  msg('m4', 'image', '[foto]', null), msg('m5', 'audio', '[áudio]', '333'), msg('m6', 'video', '[vídeo]', '444'), msg('m7', 'image', '[foto]', 'pdf'),
  msg('m8', 'image', '[foto] Olha a peça', null, { direction: 'out', author: 'humano', status: 'lida', media_path: 'c1/enviada.jpg' }),
]
const META = { 111: 'image/jpeg', 222: 'image/png', 333: 'audio/ogg; codecs=opus', pdf: 'application/pdf' }
const stored = { 'c1/enviada.jpg': 'image/jpeg' }, metaCalls = []
let expired = true

// Supabase e Meta como a função os vê
globalThis.fetch = async (url, init = {}) => {
  url = String(url)
  if (url.startsWith('https://graph.facebook.com/')) {
    const id = url.split('/').pop(); metaCalls.push(id)
    if (id === 'vencida' && expired) return Response.json({ error: { message: 'arquivo vencido' } }, { status: 400 })
    return Response.json({ url: 'https://lookaside/' + id, mime_type: META[id] ?? 'image/webp', file_size: photo.length })
  }
  if (url.startsWith('https://lookaside/')) return new Response(photo)
  if (url.includes('/whatsapp_settings')) return Response.json([{ access_token: 'EAAteste' }])
  if (url.includes('/storage/v1/object/')) { stored[url.split('/atendimento/')[1]] = init.headers['Content-Type']; return Response.json({}) }
  const m = msgs.filter(x => x.id === /id=eq\.(\w+)/.exec(url)[1])
  if (init.method === 'PATCH') { Object.assign(m[0], JSON.parse(init.body)); return new Response('') }
  return Response.json(m)
}
await build({ entryPoints: ['functions/api/whatsapp/media.ts'], bundle: true, format: 'esm', platform: 'neutral', outfile: '/tmp/e2e-media.mjs', logLevel: 'error' })
const { onRequestPost } = await import('/tmp/e2e-media.mjs')
const callMedia = body => onRequestPost({ env: { SUPABASE_URL: SUPA, SUPABASE_KEY: 'x' }, request: new Request('http://x/', { method: 'POST', headers: { Authorization: 'Bearer t' }, body }) })

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-proxy-server', '--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1360, height: 1000 }, deviceScaleFactor: 2, locale: 'pt-BR' })
page.setDefaultTimeout(10000)
const errors = []; page.on('pageerror', e => errors.push(e.message))
process.on('unhandledRejection', async e => { console.log('ERRO:', e.message, errors); await page.screenshot({ path: `${shots}/FAIL.png` }); process.exit(1) })
const user = { id: 'u1', aud: 'authenticated', role: 'authenticated', email: 'admin@teste.local', app_metadata: {}, user_metadata: {}, created_at: now }
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const session = { access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: 'u1', exp })}.x`, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp, user }
await page.addInitScript(s => localStorage.setItem('sb-127-auth-token', s), JSON.stringify(session))
await page.route(SUPA + '/**', async r => {
  const url = r.request().url(), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  const send = o => r.fulfill({ headers: h, json: o })
  if (r.request().method() === 'OPTIONS') return r.fulfill({ headers: h })
  if (url.includes('/auth/v1/user')) return send(user)
  if (url.includes('/rpc/')) return send(true)
  if (url.includes('/object/sign/')) {
    if (r.request().method() === 'GET') return r.fulfill({ headers: h, contentType: 'image/png', body: photo })
    return send(r.request().postDataJSON().paths.map(path => stored[path] ? { path, signedURL: `/object/sign/atendimento/${path}?token=1`, error: null } : { path, signedURL: null, error: 'x' }))
  }
  if (url.includes('/wa_conversations')) return send(conv)
  if (url.includes('/wa_messages')) return send(msgs)
  return send([])
})
await page.route('**/api/whatsapp/media', async r => {
  const res = await callMedia(r.request().postData())
  await r.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() })
})

await page.goto(`${BASE}/gestor/atendimento/c1`)
const bubble = i => page.locator('.bubble').nth(i)
await bubble(0).locator('img').waitFor(); await bubble(1).locator('img').waitFor(); await bubble(4).locator('audio').waitFor()
await page.waitForFunction(() => [...document.querySelectorAll('.bubble-photo')].length === 3 && [...document.querySelectorAll('.bubble-photo')].every(i => i.naturalWidth > 0))
ok(stored['c1/m1.jpg'] === 'image/jpeg' && stored['c1/m2.png'] === 'image/png', 'fotos do cliente guardadas no bucket e exibidas')
ok(await bubble(0).locator('.bubble-text').innerText() === 'emblema da academia' && await bubble(1).locator('.bubble-text').count() === 0, 'legenda aparece sem "[foto]"')
ok((await bubble(0).locator('a').getAttribute('href')).includes('c1/m1.jpg'), 'clicar abre a foto inteira')
ok(stored['c1/m5.ogg'] === 'audio/ogg', 'áudio do cliente continua abrindo')
ok(await bubble(7).locator('img').getAttribute('alt') === 'Foto enviada' && await bubble(7).locator('.bubble-text').innerText() === 'Olha a peça', 'foto enviada pela loja continua igual')
await bubble(2).getByText('arquivo vencido').waitFor()
await bubble(6).getByText('Formato de foto não reconhecido').waitFor()
ok(await bubble(3).innerText().then(t => t.startsWith('[foto]')) && await bubble(5).innerText().then(t => t.startsWith('[vídeo]')), 'foto antiga sem ID e vídeo continuam como texto')
await page.locator('.chat').screenshot({ path: `${shots}/foto-recebida.png` })
await page.waitForTimeout(5000) // passa por uma atualização automática da conversa
ok(metaCalls.filter(x => x === 'vencida').length === 1 && metaCalls.filter(x => x === '111').length === 1, 'não fica pedindo de novo à Meta')
expired = false; await bubble(2).getByRole('button', { name: 'Tentar de novo' }).click()
await bubble(2).locator('img').waitFor(); ok(true, 'Tentar de novo carrega a foto')
ok((await callMedia(JSON.stringify({ message_id: 'm6' }))).status === 400, 'a função recusa outros tipos')
ok(errors.length === 0, 'sem erros na página ' + errors.join())
await browser.close(); console.log('TODOS_OS_TESTES_PASSARAM')
