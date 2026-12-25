// E2E do áudio gravado no Atendimento (banco local recém-resetado: tests/e2e/reset-local.sh).
// Usa o microfone falso do Chromium e a função /api/whatsapp/send de verdade; só a Meta é simulada.
// Precisa do ffmpeg/ffprobe para conferir o arquivo que iria para o cliente.
import { chromium } from 'playwright-core'
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const BASE = 'http://127.0.0.1:5173'
const DB = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SUPABASE_URL = 'http://127.0.0.1:54321'
const SUPABASE_KEY = process.env.VITE_SUPABASE_ANON_KEY
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const sql = (q) => execFileSync('psql', [DB, '-qtA', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim()
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const probe = (file) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' }))

const newConv = (wa, name) => sql(`insert into wa_conversations (wa_id, profile_name, stage, mode, last_customer_at) values ('${wa}', '${name}', 'novo', 'robo', now()) returning id`).split('\n')[0]
const conv = newConv('5521975550001', 'Cliente Teste'), other = newConv('5521975550002', 'Outro Teste')
sql(`insert into wa_messages (conversation_id, direction, author, body) values ('${conv}', 'in', 'cliente', 'Consegue me explicar por áudio?')`)
sql(`update whatsapp_settings set access_token = 'EAAteste', phone_number_id = '123' where id = 1`)

// Meta simulada: guarda o que receberia
const uploads = [], messages = []; let failMeta = false
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('https://graph.facebook.com/')) return realFetch(url, init)
  if (String(url).endsWith('/media')) {
    if (failMeta) return Response.json({ error: { message: 'falha simulada' } }, { status: 500 })
    uploads.push(init.body); return Response.json({ id: 'media1' })
  }
  messages.push(JSON.parse(init.body)); return Response.json({ messages: [{ id: 'wamid.e2e' + messages.length }] })
}
await build({ entryPoints: ['functions/api/whatsapp/send.ts'], bundle: true, format: 'esm', platform: 'neutral', outfile: '/tmp/e2e-send.mjs', logLevel: 'error' })
const { onRequestPost } = await import('/tmp/e2e-send.mjs')
const callSend = (auth, body) => onRequestPost({ env: { SUPABASE_URL, SUPABASE_KEY }, request: new Request('http://x/api/whatsapp/send', { method: 'POST', headers: { Authorization: auth }, body }) })

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-proxy-server', '--no-sandbox', '--use-fake-device-for-media-stream'] })
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2, locale: 'pt-BR', permissions: ['microphone'] })
const page = await ctx.newPage()
page.setDefaultTimeout(10000)
const errors = []
page.on('pageerror', e => errors.push(e.message))
process.on('unhandledRejection', async e => { console.log('ERRO:', e.message); console.log(errors); await page.screenshot({ path: `${shots}/FAIL.png`, fullPage: true }); process.exit(1) })
let auth = ''
await page.route('**/api/whatsapp/send', async r => {
  auth = r.request().headers().authorization
  const res = await callSend(auth, r.request().postData())
  await r.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() })
})
// guarda os microfones abertos, para conferir que são desligados
await page.addInitScript(() => {
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  window.mics = []
  navigator.mediaDevices.getUserMedia = async c => { const s = await orig(c); window.mics.push(...s.getTracks()); return s }
})
const micsOff = () => page.evaluate(() => window.mics.length > 0 && window.mics.every(t => t.readyState === 'ended'))

await page.goto(BASE + '/gestor/login')
await page.getByLabel('E-mail').fill('admin@teste.local'); await page.getByLabel('Senha').fill('senha-teste-123')
await page.getByRole('button', { name: 'Entrar' }).click(); await page.waitForURL('**/dashboard')
await page.goto(`${BASE}/gestor/atendimento/${conv}`)
const mic = page.getByRole('button', { name: '🎤 Áudio' }), stop = page.getByRole('button', { name: 'Parar' })
const discard = page.getByRole('button', { name: 'Descartar' }), send = page.getByRole('button', { name: 'Enviar áudio' })
const box = page.getByPlaceholder('Escreva sua resposta...')
await box.fill('rascunho')
await page.locator('.chat').screenshot({ path: `${shots}/audio-0-botao.png` })

await mic.click(); await page.getByText('Gravando').waitFor()
await discard.click(); await box.waitFor()
ok(await box.inputValue() === 'rascunho' && await micsOff(), 'descartar desliga o microfone e mantém o texto digitado')

await mic.click(); await page.getByText('0:03').waitFor()
await page.locator('.chat').screenshot({ path: `${shots}/audio-1-gravando.png` })
await stop.click(); await send.waitFor()
ok(await micsOff(), 'parar desliga o microfone')
ok(messages.length === 0, 'nada é enviado antes de conferir')
await page.locator('.chat').screenshot({ path: `${shots}/audio-2-ouvir.png` })

failMeta = true; await send.click()
await page.locator('.toast', { hasText: 'falha simulada' }).waitFor()
await send.waitFor()
ok(sql(`select count(*) from storage.objects where bucket_id = 'atendimento'`) === '0' && sql(`select count(*) from wa_messages where type = 'audio'`) === '0', 'se a Meta falhar, a gravação continua na tela e nada fica pela metade')
failMeta = false; await send.click(); await box.waitFor()

ok(messages.length === 1 && messages[0].to === '5521975550001' && messages[0].type === 'audio' && messages[0].audio.voice === true && messages[0].audio.id === 'media1', 'vai para o cliente certo como mensagem de voz')
const file = uploads[0].get('file')
fs.writeFileSync('/tmp/e2e-audio.ogg', Buffer.from(await file.arrayBuffer()))
const p = probe('/tmp/e2e-audio.ogg')
ok(p.format.format_name === 'ogg' && p.streams.length === 1 && p.streams[0].codec_name === 'opus' && p.streams[0].channels === 1 && uploads[0].get('type').startsWith('audio/ogg'), 'arquivo é OGG/Opus mono')
ok(Math.abs(Number(p.format.duration) - 3.2) < 0.8, `duração certa (${p.format.duration}s)`)
const vol = execFileSync('sh', ['-c', 'ffmpeg -hide_banner -i /tmp/e2e-audio.ogg -af volumedetect -f null - 2>&1'], { encoding: 'utf8' })
ok(Number(/max_volume: (-?[\d.]+)/.exec(vol)[1]) > -40, 'o áudio tem som')
ok(sql(`select m.type || '|' || m.author || '|' || m.body || '|' || (m.media_path like '${conv}/%.ogg') || '|' || c.mode || '|' || c.last_preview from wa_messages m join wa_conversations c on c.id = m.conversation_id where m.type = 'audio'`)
  === 'audio|humano|[áudio]|true|humano|Você: [áudio]', 'mensagem gravada e conversa assumida')
const bubble = page.locator('.bubble.out audio')
await bubble.waitFor()
await page.waitForFunction(() => document.querySelector('.bubble.out audio').duration > 2)
ok(await bubble.getAttribute('aria-label') === 'Áudio enviado' && await box.inputValue() === 'rascunho', 'áudio enviado toca na conversa')
await page.locator('.chat').screenshot({ path: `${shots}/audio-3-enviado.png` })

// a foto usa o mesmo envio: continua indo com o texto como legenda
await page.getByLabel('Escolher fotos').setInputFiles('tests/e2e/foto.png')
await page.getByRole('button', { name: 'Enviar', exact: true }).click()
await page.locator('.bubble.out img').waitFor()
const photo = messages.pop()
ok(photo.type === 'image' && photo.image.caption === 'rascunho' && uploads[1].get('type') === 'image/jpeg', 'foto continua sendo enviada com legenda')

// a função recusa caminhos de outra conversa e áudio com texto
const uuid = crypto.randomUUID()
for (const [body, m] of [[{ conversation_id: conv, media_path: `${other}/${uuid}.ogg` }, 'arquivo de outra conversa'], [{ conversation_id: conv, media_path: `${conv}/${uuid}.exe` }, 'outro tipo de arquivo'], [{ conversation_id: conv, media_path: `${conv}/${uuid}.ogg`, text: 'oi' }, 'áudio com texto']]) {
  ok((await callSend(auth, JSON.stringify(body))).status === 400, 'recusa ' + m)
}

// sair da conversa no meio da gravação desliga o microfone
await mic.click(); await page.getByText('Gravando').waitFor()
await page.getByRole('link', { name: '← Atendimento' }).click(); await page.waitForURL('**/gestor/atendimento')
await page.waitForFunction(() => window.mics.every(t => t.readyState === 'ended'), null, { timeout: 3000 })
ok(messages.length === 1, 'sair da conversa desliga o microfone e não envia')

// Safari grava em MP4/AAC: vira OGG se o navegador souber converter; senão vai como M4A
execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=2', '-ac', '1', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '/tmp/e2e-safari.mp4'])
const out = await page.evaluate(async b64 => {
  const { toWhatsAppAudio } = await import('/src/lib/audio.ts')
  const c = await toWhatsAppAudio(new Blob([Uint8Array.from(atob(b64), x => x.charCodeAt(0))], { type: 'audio/mp4' }))
  return { ext: c.ext, b64: btoa(String.fromCharCode(...new Uint8Array(await c.blob.arrayBuffer()))) }
}, fs.readFileSync('/tmp/e2e-safari.mp4').toString('base64'))
fs.writeFileSync('/tmp/e2e-safari-out', Buffer.from(out.b64, 'base64'))
const sp = probe('/tmp/e2e-safari-out')
ok(sp.streams[0].codec_name === (out.ext === 'ogg' ? 'opus' : 'aac') && Math.abs(Number(sp.format.duration) - 2) < 0.3, `gravação do Safari sai em ${out.ext}`)

// celular e microfone bloqueado
await page.setViewportSize({ width: 390, height: 844 })
await page.goto(`${BASE}/gestor/atendimento/${conv}`); await mic.waitFor()
ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'cabe na tela do celular')
await page.locator('.chat').screenshot({ path: `${shots}/audio-4-celular.png` })
await page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('x', 'NotAllowedError')) })
await mic.click()
await page.locator('.toast', { hasText: 'bloqueou o microfone' }).waitFor(); await box.waitFor()
ok(true, 'microfone bloqueado mostra o que fazer')
ok(errors.length === 0, 'sem erros na página ' + errors.join())
await browser.close(); console.log('TODOS_OS_TESTES_PASSARAM')
