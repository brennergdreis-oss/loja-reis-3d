// E2E do pós-venda e dos depoimentos (banco local recém-resetado: tests/e2e/reset-local.sh).
// A Meta é simulada no banco, no navegador e no robô: nada sai da máquina.
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const BASE = 'http://127.0.0.1:5173', API = 'http://127.0.0.1:54321'
const DB = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const sql = (q) => execFileSync('psql', [DB, '-qtA', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim()
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const KEY = /VITE_SUPABASE_ANON_KEY=(.*)/.exec(fs.readFileSync('.env.local', 'utf8'))[1].trim()

// robô empacotado, com a Meta e a IA interceptadas
const bundle = '/tmp/bot-e2e.mjs'
execFileSync('npx', ['esbuild', 'functions/_lib/bot.ts', '--bundle', '--format=esm', '--platform=node', `--outfile=${bundle}`, '--log-level=error'])
const { runBotJob } = await import(bundle)
const sent = [], ai = []
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  const u = String(url?.url ?? url)
  if (u.includes('graph.facebook.com')) { sent.push(JSON.parse(init.body)); return Response.json({ messages: [{ id: 'wamid.bot' + crypto.randomUUID() }] }) }
  if (u.includes('anthropic.com')) {
    ai.push(JSON.parse(init.body))
    return Response.json({ id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: JSON.stringify({ resposta: 'Obrigado!', transferir_para_humano: false, motivo: '', enviar_catalogo: false, mostrar_produtos: '', mostrar_opcoes: '', foto_da_escolha: { produto: '', opcao: '' } }) }] })
  }
  return realFetch(url, init)
}

sql(`create or replace function public.wa_http_post(p_url text, p_token text, p_body text, out status integer, out content text) language plpgsql as $$
  begin status := 200; content := jsonb_build_object('messages', jsonb_build_array(jsonb_build_object('id', 'wamid.' || gen_random_uuid())))::text; end $$;
  update whatsapp_settings set access_token = 'EAAx', phone_number_id = '1', waba_id = '2', anthropic_api_key = 'x', bot_enabled = true, followup_start_hour = 0, followup_end_hour = 24;
  insert into products (name, slug, price) values ('Papai Noel tricô', 'papai-noel', 29.90);`)
const orders = ['Mariana Souza', 'Carlos Dias', 'Júlia Reis'].map((n, i) => sql(`with c as (insert into customers (name, whatsapp) values ('${n}', '3199000000${i}') returning id)
  insert into orders (customer_id) select id from c returning id`))
orders.forEach(o => sql(`insert into order_items (order_id, product_id, name, quantity, unit_price) select '${o}', id, name, 1, price from products; update orders set delivery_status = 'a_caminho' where id = '${o}'`))

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-proxy-server', '--no-sandbox'] })
const errors = []
const open = async (viewport) => {
  const p = await (await browser.newContext({ viewport, deviceScaleFactor: 2, locale: 'pt-BR' })).newPage()
  p.setDefaultTimeout(10000); p.on('pageerror', e => errors.push(e.message)); return p
}
const page = await open({ width: 1280, height: 900 })
process.on('unhandledRejection', async e => { console.log('ERRO:', e.message, errors); await page.screenshot({ path: `${shots}/FAIL.png`, fullPage: true }); process.exit(1) })
const calls = []
await page.route('**/api/whatsapp/templates', r => {
  calls.push(r.request().postDataJSON())
  sql(`update whatsapp_settings set templates = '{"pos_venda":"${calls.length > 1 ? 'APPROVED' : 'PENDING'}"}'`)
  return r.fulfill({ json: { ok: true, created: ['pos_venda'] } })
})
await page.goto(BASE + '/gestor/login')
await page.getByLabel('E-mail').fill('admin@teste.local'); await page.getByLabel('Senha').fill('senha-teste-123')
await page.getByRole('button', { name: 'Entrar' }).click(); await page.waitForURL('**/dashboard')

// liga o pós-venda
await page.goto(BASE + '/gestor/depoimentos')
await page.getByLabel(/Perguntar ao cliente/).check()
await page.getByRole('button', { name: 'Salvar' }).click()
await page.getByText('Mensagem em análise pela Meta').waitFor()
ok(calls[0].create && calls[0].only === 'pos_venda', 'ligar envia só o modelo do pós-venda para a Meta')
await page.reload(); await page.getByText('Mensagem aprovada pela Meta').waitFor()
ok(calls[1].create === false, 'abrir a tela confere a aprovação')

// pedido entregue: o banco envia
sql(`update orders set delivery_status = 'entregue' where id = '${orders[0]}'; update order_events set created_at = now() - interval '25 hours' where order_id = '${orders[0]}'`)
sql(`update whatsapp_settings set pos_venda_since = now() - interval '2 days'`)
ok(sql('select pos_venda_run()') === orders[0], 'pergunta enviada 1 dia depois da entrega')

// cliente responde no WhatsApp
const answer = async (i, text) => {
  const wa = `553199000000${i}`
  const conv = sql(`insert into wa_conversations (wa_id, profile_name, last_customer_at) values ('${wa}', 'x', now()) on conflict (wa_id) do update set last_customer_at = now() returning id`)
  const msg = sql(`insert into wa_messages (conversation_id, direction, author, body) values ('${conv}', 'in', 'cliente', '${text}') returning id`)
  const job = sql(`insert into wa_bot_jobs (conversation_id, message_id) values ('${conv}', '${msg}') returning id`)
  sent.length = 0
  await runBotJob({ SUPABASE_URL: API, SUPABASE_KEY: KEY }, job, 0)
  return sql(`select mode || '|' || needs_human || '|' || stage from wa_conversations where id = '${conv}'`)
}
let st = await answer(0, 'Recebi, tudo certo!')
const link = /https:\/\/reis3d\.com\.br(\/depoimento\/[0-9a-f-]+)/.exec(sent[0]?.text?.body ?? '')?.[1]
ok(sent.length === 1 && link && !ai.length && st === 'robo|false|concluido', 'tudo certo: manda o link, sem IA, e conclui a conversa')
await answer(0, 'Ficou lindo, amei')
ok(ai.length === 1 && ai[0].system[1].text.includes('Pós-venda') && ai[0].system[1].text.includes(link) && sent.length === 1, 'resposta escrita: a IA sabe do pós-venda e não vai o menu')
sql(`update orders set tracking_code = 'AB123456789BR' where id = '${orders[1]}'; select pos_venda_send('${orders[1]}')`)
st = await answer(1, 'Ainda não recebi')
ok(sent[0].text.body.includes('AB123456789BR') && st.startsWith('humano|true'), 'não recebeu: manda o rastreio e chama o Brenner')
sql(`select pos_venda_send('${orders[2]}')`)
st = await answer(2, 'Tive um problema')
ok(st.startsWith('humano|true') && !sent[0].text.body.includes('/depoimento/'), 'problema: chama o Brenner, sem pedir depoimento')

// formulário no celular
const photo = process.env.FOTO ?? 'tests/e2e/foto.png'
const phone = await open({ width: 390, height: 844 })
await phone.goto(BASE + link)
await phone.getByRole('heading', { name: 'Mariana, conta como foi?' }).waitFor()
await phone.getByRole('button', { name: 'Enviar depoimento' }).click()
ok(/estrelas/.test(await phone.getByRole('alert').innerText()), 'exige a nota')
await phone.getByLabel('5 de 5').check({ force: true })
await phone.getByLabel(/O que você achou/).fill('Chegou certinho e o acabamento ficou lindo!')
await phone.getByLabel(/Foto da peça/).setInputFiles(photo)
await phone.getByLabel(/Autorizo/).check()
await phone.waitForFunction(() => (document.querySelector('.review-preview')?.naturalWidth ?? 0) > 0)
ok(await phone.locator('.review-preview').evaluate(i => i.clientHeight) > 60, 'mostra a foto escolhida')
await phone.evaluate(() => window.scrollTo(0, 0))
await phone.screenshot({ path: `${shots}/depoimento-celular.png`, fullPage: true })
await phone.getByRole('button', { name: 'Enviar depoimento' }).click()
await phone.getByText('Obrigado pelo depoimento').waitFor()
await phone.reload(); await phone.getByText('Obrigado pelo depoimento').waitFor()
const stored = sql(`select photo_path from reviews where order_id = '${orders[0]}'`)
ok((await realFetch(`${API}/storage/v1/object/depoimentos/${stored}`, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } })).status >= 400, 'visitante não abre a foto antes da aprovação')
const up = (name, type = 'image/jpeg') => realFetch(`${API}/storage/v1/object/depoimentos/${name}`, { method: 'POST', headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': type }, body: 'x' })
ok((await up(`${crypto.randomUUID()}/${crypto.randomUUID()}.jpg`)).status >= 400 && (await up(stored.split('/')[0] + `/${crypto.randomUUID()}.jpg`)).status >= 400, 'sem link válido, ou já respondido, não sobe arquivo')
await phone.goto(BASE + '/depoimento/abc'); await phone.getByText('Link não encontrado').waitFor()

// os outros dois: um sem autorização
sql(`update reviews set rating = 5, comment = 'Meu filho adorou.', display_name = 'Carlos', allow_publish = true, status = 'pendente', submitted_at = now() - interval '1 day' where order_id = '${orders[1]}'`)
sql(`update reviews set rating = 4, comment = 'Bom.', display_name = 'Júlia', status = 'pendente', submitted_at = now() - interval '2 days' where order_id = '${orders[2]}'`)

// aprovação
await page.goto(BASE + '/gestor/depoimentos')
const row = (n) => page.locator('.review-row').filter({ hasText: n })
await row('Mariana').waitFor()
await page.waitForFunction(() => { const i = document.querySelector('.review-photo'); return i?.complete && i.naturalWidth > 0 })
ok(await row('Júlia').getByRole('button', { name: 'Publicar na loja' }).count() === 0, 'sem autorização não dá para publicar')
await page.screenshot({ path: `${shots}/depoimentos-gestor.png`, fullPage: true })
for (const n of ['Mariana', 'Carlos']) { await row(n).getByRole('button', { name: 'Publicar na loja' }).click(); await row(n).waitFor({ state: 'detached' }) }
await page.getByText('Falta 1.').waitFor()
await phone.goto(BASE + '/'); await phone.locator('.product-card').first().waitFor()
ok(await phone.locator('#depoimentos').count() === 0, 'com 2 aprovados a loja não mostra')
sql(`update reviews set allow_publish = true, status = 'aprovado' where order_id = '${orders[2]}'`)

// loja
const shop = await open({ width: 1280, height: 900 })
for (const [path, name] of [['/', 'loja'], ['/produto/papai-noel', 'produto']]) {
  await shop.goto(BASE + path)
  await shop.locator('.review-card').first().waitFor()
  await shop.locator('#depoimentos').scrollIntoViewIfNeeded()
  await shop.waitForFunction(() => { const i = document.querySelector('.review-card img'); return i?.complete && i.naturalWidth > 0 })
  ok(await shop.locator('.review-card').count() === 3 && await shop.getByText('Compra verificada').count() === 3, `${name}: 3 depoimentos com a foto e o selo`)
  await shop.locator('#depoimentos').screenshot({ path: `${shots}/depoimentos-${name}.png` })
}

// tirar da loja apaga a foto pública
const pub = sql(`select public_photo_path from reviews where order_id = '${orders[0]}'`)
await page.reload(); await page.getByRole('button', { name: /^Na loja/ }).click()
await row('Mariana').getByRole('button', { name: 'Tirar da loja' }).click(); await row('Mariana').waitFor({ state: 'detached' })
ok(sql(`select count(*) from storage.objects where name = '${pub}'`) === '0', 'tirar da loja apaga a cópia pública da foto')

// pedido: link e envio manual
await page.goto(`${BASE}/gestor/pedidos/${orders[0]}`)
await page.getByText('recebeu, tudo certo').waitFor()
await page.getByRole('link', { name: 'ver depoimento' }).waitFor()
ok(errors.length === 0, 'sem erros no navegador ' + errors.join())
await browser.close()
console.log('TODOS_OS_TESTES_PASSARAM')
