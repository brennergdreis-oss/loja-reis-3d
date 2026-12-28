// E2E do pedido fechado dentro do Atendimento (banco local recém-resetado: tests/e2e/reset-local.sh).
// Mercado Pago, Melhor Envio, ViaCEP e WhatsApp são simulados: nada sai da máquina.
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const BASE = 'http://127.0.0.1:5173'
const DB = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const sql = (q) => execFileSync('psql', [DB, '-qtA', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim()
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }

sql(`create or replace function public.mp_http(p_method text, p_url text, p_token text, p_body text, out status integer, out content text) language plpgsql as $$
  begin status := 201; content := '{"id":"pref1","init_point":"https://www.mercadopago.com.br/checkout/teste"}'; end $$;
  create or replace function public.mp_http_idem(p_url text, p_token text, p_body text, p_key text, out status integer, out content text) language plpgsql as $$
  begin status := 201; content := jsonb_build_object('id', 1, 'point_of_interaction', jsonb_build_object('transaction_data', jsonb_build_object('qr_code', '00020126PIX' || (p_body::jsonb->>'transaction_amount'))))::text; end $$;
  create or replace function public.frete_cotar(p_cep text, p_items jsonb) returns jsonb language sql as $$
  select '{"ok":true,"options":[{"id":"1","company":"Loggi","name":"Expresso","price":17.08,"days":8},{"id":"2","company":"Correios","name":"PAC","price":19.9,"days":10},{"id":"retirada","company":"","name":"Retirada","price":0,"days":null}]}'::jsonb $$;`)
sql(`update payment_settings set mp_enabled = true, mp_access_token = 'APP_USR-teste'`)
sql(`insert into products (name, slug, price, option_label, option_values, note_label) values ('Caneca personalizada de clubes', 'caneca', 110.90, 'Clube', '{Flamengo,Cruzeiro}', 'Nome para personalizar a caneca')`)
const conv = sql(`insert into wa_conversations (wa_id, profile_name, stage, mode, last_customer_at) values ('5521975550000', 'dudu', 'em_atendimento', 'humano', now()) returning id`).split('\n')[0]
sql(`insert into wa_messages (conversation_id, direction, author, body) values ('${conv}', 'in', 'cliente', 'Então eu quero 2'), ('${conv}', 'in', 'cliente', 'Uma com nome de Eduardo e outra com nome de Magro')`)

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-proxy-server', '--no-sandbox'] })
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2, locale: 'pt-BR' })).newPage()
page.setDefaultTimeout(10000)
const errors = []
page.on('pageerror', e => errors.push(e.message))
process.on('unhandledRejection', async e => { console.log('ERRO:', e.message); console.log(errors); await page.screenshot({ path: `${shots}/FAIL.png`, fullPage: true }); process.exit(1) })
const sent = []; let failNext = null
await page.route('**/viacep.com.br/**', r => r.fulfill({ json: { logradouro: 'Rua das Flores', bairro: 'Centro', localidade: 'Rio de Janeiro', uf: 'RJ' } }))
await page.route('**/api/whatsapp/send', r => {
  const t = r.request().postDataJSON().text
  if (failNext && t.startsWith(failNext)) { failNext = null; return r.fulfill({ status: 502, json: { ok: false, error: 'falha simulada' } }) }
  sent.push(t); return r.fulfill({ json: { ok: true } })
})

await page.goto(BASE + '/gestor/login')
await page.getByLabel('E-mail').fill('admin@teste.local'); await page.getByLabel('Senha').fill('senha-teste-123')
await page.getByRole('button', { name: 'Entrar' }).click(); await page.waitForURL('**/dashboard')
await page.goto(`${BASE}/gestor/atendimento/${conv}`)
await page.getByRole('tab', { name: /Pedido/ }).click()
const finish = page.getByRole('button', { name: /^Concluir/ })
// o texto do label inclui as opções do select: procura pelo começo
const select = (label) => page.locator('.conv-order label').filter({ hasText: new RegExp('^' + label) }).locator('select')
const nb = (t) => t.replaceAll('\u00a0', ' ') // o R$ vem com espaço não separável
const alert = page.locator('.conv-order .alert.error')

await finish.click(); ok(/nome do cliente/.test(await alert.innerText()), 'avisa o que falta')
await page.getByLabel('Nome completo').fill('Eduardo Lima')
await select('Produto').selectOption({ label: 'Caneca personalizada de clubes (R$ 110,90)' })
await finish.click(); ok(/Escolha clube/.test(await alert.innerText()), 'exige o clube')
await select('Clube').selectOption('Flamengo')
await page.getByLabel('Nome para personalizar a caneca').fill('Eduardo')
await page.getByRole('button', { name: 'Repetir com outro detalhe' }).click()
await page.getByLabel('Nome para personalizar a caneca').nth(1).fill('Magro')
await page.getByLabel('CEP do cliente').fill('20000-000')
await page.waitForFunction(() => [...document.querySelectorAll('.conv-order input')].some(i => i.value === 'Rua das Flores'))
await page.getByLabel('Número').fill('10')
await page.getByRole('button', { name: 'Calcular frete' }).click()
await page.getByText('Loggi Expresso').click()
ok(await page.locator('[role=radiogroup] .ship-option').count() === 2, 'mostra só as opções de envio')
ok(nb(await page.locator('.conv-order-total strong').innerText()) === 'Total R$ 238,88', 'soma produtos e frete')
await page.getByRole('tab', { name: 'Cliente' }).click(); await page.getByRole('tab', { name: /Pedido/ }).click()
ok(await page.getByLabel('Nome completo').inputValue() === 'Eduardo Lima', 'trocar de aba não apaga o preenchido')
await page.waitForTimeout(4500) // passa por uma atualização automática da conversa
ok(await page.getByLabel('Número').inputValue() === '10', 'a atualização da conversa não apaga o preenchido')
await page.screenshot({ path: `${shots}/pedido-1-form.png`, fullPage: true })

await finish.click()
const msg = page.getByLabel('Mensagem (pode editar)')
await msg.waitFor()
const text = await msg.inputValue()
ok(text.includes('Clube: Flamengo · Nome para personalizar a caneca: Magro') && text.includes('https://www.mercadopago.com.br/checkout/teste') && nb(text).includes('R$ 238,88'), 'mensagem com itens, total e link')
ok(sent.length === 0, 'nada é enviado antes de conferir')
await page.screenshot({ path: `${shots}/pedido-2-link.png`, fullPage: true })
await page.getByRole('button', { name: 'Enviar na conversa' }).click()
await page.locator('.toast', { hasText: 'Enviado ao cliente' }).waitFor()
ok(sent.length === 1 && sent[0] === text, 'mensagem enviada uma vez')
ok(nb(sql(`select c.name || '|' || c.address || '|' || o.shipping || '|' || o.delivery_info from wa_manual_orders m join orders o on o.id = m.order_id join customers c on c.id = o.customer_id`))
  === 'Eduardo Lima|Rua das Flores, 10, Centro, Rio de Janeiro/RJ · CEP 20000-000|17.08|Loggi Expresso, 8 dias úteis, R$ 17,08 · Eduardo Lima · Rua das Flores, 10, Centro, Rio de Janeiro/RJ · CEP 20000-000', 'cliente e entrega gravados')

// cobra o mesmo pedido por PIX; a segunda mensagem falha e o reenvio manda só o código
await page.getByRole('button', { name: 'PIX', exact: true }).click()
await page.getByLabel(/PIX copia e cola \(vai/).waitFor()
failNext = '00020126'
await page.getByRole('button', { name: 'Enviar na conversa' }).click()
await page.locator('.toast', { hasText: 'falha simulada' }).waitFor()
await page.getByRole('button', { name: 'Enviar na conversa' }).click()
await page.waitForFunction(() => !document.querySelector('.conv-order .highlight'))
ok(sent.length === 3 && sent[2] === '00020126PIX238.88', 'reenvio não repete a mensagem já enviada')

// segundo pedido: item personalizado, endereço do cadastro, frete a combinar, sem cobrança
await page.getByLabel(/Usar o endereço do cadastro/).waitFor()
await select('Produto').selectOption('avulso')
await page.getByLabel('Nome do item').fill('Chaveiro com nome'); await page.getByLabel('Valor unit. (R$)').fill('19,90')
await select('Entrega').selectOption('a_combinar')
await page.getByText('Receber por fora / combinar').click()
await finish.click(); await msg.waitFor()
ok(!(await msg.inputValue()).includes('http') && /Frete a combinar/.test(await msg.inputValue()), 'pedido sem cobrança')
ok(sql('select count(*) from customers') === '1' && sql('select count(*) from wa_manual_orders') === '2', 'não duplica o cliente')

await page.goto(BASE + '/gestor/pedidos')
await page.getByText('💬 Atendimento').first().waitFor()
ok(await page.getByText('💬 Atendimento').count() === 2 && await page.getByText('🛒 Site').count() === 0, 'lista de Pedidos mostra a origem')
// Novo pedido (menu Pedidos): CEP, cotação, escolha e total
await page.goto(BASE + '/gestor/pedidos/novo')
const field = (label) => page.locator('label').filter({ hasText: new RegExp('^' + label) }).locator('select')
await field('Cliente').selectOption({ label: 'Eduardo Lima' })
ok(await page.getByLabel('CEP do cliente').inputValue() === '20000-000', 'traz o CEP do cadastro')
await field('Produto').selectOption({ label: 'Caneca personalizada de clubes (R$ 110,90)' })
await field('Clube').selectOption('Flamengo')
await page.getByRole('button', { name: 'Calcular frete' }).click()
await page.getByText('Loggi Expresso').click()
ok(nb(await page.locator('.totals-bar strong').innerText()) === 'R$ 127,98', 'Novo pedido soma o frete escolhido')
await page.getByText('Correios PAC').click()
ok(nb(await page.getByLabel(/^Informações de entrega/).inputValue()) === 'Correios PAC, 10 dias úteis, R$ 19,90 · Rua das Flores, 10, Centro, Rio de Janeiro/RJ · CEP 20000-000', 'trocar a opção troca a entrega')
ok(await page.evaluate(() => { const p = document.querySelector('.items').getBoundingClientRect(); return [...document.querySelectorAll('.item-row > *')].every(e => e.getBoundingClientRect().right <= p.right + 1) }), 'subtotal dentro do quadro')
await page.setViewportSize({ width: 1360, height: 1250 })
await page.screenshot({ path: `${shots}/pedido-4-novo.png`, fullPage: true })
await page.getByLabel('Qtd.').fill('2')
await page.getByText('Calcule o frete de novo').waitFor(); ok(true, 'avisa quando a cotação ficou velha')
await page.getByRole('button', { name: 'Calcular frete' }).click(); await page.getByText('Loggi Expresso').click()
await page.getByRole('button', { name: 'Salvar pedido' }).click(); await page.getByRole('heading', { name: /Pedido nº 3/ }).waitFor()
ok(sql("select shipping || '|' || delivery_method from orders where number = 3") === '17.08|entrega', 'frete gravado no pedido')
await page.setViewportSize({ width: 390, height: 844 })
await page.goto(`${BASE}/gestor/atendimento/${conv}`); await page.getByRole('tab', { name: /Pedido/ }).click()
ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'cabe na tela do celular')
await page.screenshot({ path: `${shots}/pedido-3-celular.png`, fullPage: true })
ok(errors.length === 0, 'sem erros na página ' + errors.join())
await browser.close(); console.log('TODOS_OS_TESTES_PASSARAM')
