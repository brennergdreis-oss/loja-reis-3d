// E2E da produção por partes (banco local recém-resetado: tests/e2e/reset-local.sh).
import { chromium } from 'playwright-core'
import fs from 'node:fs'
const BASE = 'http://127.0.0.1:5173'
const SUPA = 'http://127.0.0.1:54321'
const ANON = process.env.VITE_SUPABASE_ANON_KEY
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-proxy-server', '--no-sandbox'] })
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'pt-BR' })).newPage()
const errors = []
page.on('pageerror', e => errors.push('pageerror: ' + e.message))
page.on('console', m => { if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text()) })
page.on('dialog', d => d.type() === 'prompt' ? d.accept('Tampa') : d.accept())
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const toast = async (txt) => { await page.locator('.toast', { hasText: txt }).first().waitFor({ timeout: 8000 }) }
const shot = (n) => page.screenshot({ path: `${shots}/${n}.png`, fullPage: true })
process.on('unhandledRejection', async e => { console.log('ERRO:', e.message.split('\n')[0]); console.log(errors); await shot('FAIL'); process.exit(1) })
let auth = ''
const rpc = (fn, body) => fetch(`${SUPA}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: ANON, Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  .then(async r => { const t = await r.text(); if (!r.ok) throw new Error(t); return t ? JSON.parse(t) : null })
const rest = (path, method = 'GET', body) => fetch(`${SUPA}/rest/v1/${path}`, { method, headers: { apikey: ANON, Authorization: auth, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: body && JSON.stringify(body) })
  .then(async r => { const t = await r.text(); if (!r.ok) throw new Error(t); return t ? JSON.parse(t) : null })

await page.goto(BASE + '/gestor/login')
await page.getByLabel('E-mail').fill('admin@teste.local'); await page.getByLabel('Senha').fill('senha-teste-123')
await page.getByRole('button', { name: 'Entrar' }).click(); await page.waitForURL('**/dashboard')
auth = 'Bearer ' + await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.endsWith('-auth-token')) return JSON.parse(localStorage[k]).access_token })

// produto com 4 partes
await page.goto(BASE + '/gestor/produtos')
await page.getByRole('button', { name: '+ Novo produto' }).click()
await page.getByLabel('Nome *').fill('Papai Noel TESTE')
await page.getByLabel('Valor de venda (R$) *').fill('49,90')
await page.getByRole('button', { name: '+ Parte' }).click()
ok(await page.getByLabel(/^Parte \d$/).count() === 2, 'primeiro clique abre 2 partes')
await page.getByRole('button', { name: '+ Parte' }).click(); await page.getByRole('button', { name: '+ Parte' }).click()
const names = ['Parte vermelha', 'Parte branca', 'Parte preta', 'Parte cor de pele']
for (const [i, n] of names.entries()) await page.getByLabel(`Parte ${i + 1}`, { exact: true }).fill(n)
await page.locator('.fil-row', { has: page.getByLabel('Parte 2', { exact: true }) }).getByTitle('Subir').click()
await shot('partes-01-produto')
await page.getByRole('button', { name: 'Salvar' }).click(); await toast('Produto cadastrado')
await page.locator('.admin-row', { hasText: 'Papai Noel TESTE' }).getByText('4 partes').waitFor({ timeout: 8000 }); ok(true, 'produto mostra 4 partes')
await page.getByRole('button', { name: '+ Novo produto' }).click()
await page.getByLabel('Nome *').fill('Copo do Cruzeiro TESTE'); await page.getByLabel('Valor de venda (R$) *').fill('39,90')
await page.getByRole('button', { name: '+ Parte' }).click()
await page.getByLabel('Parte 1', { exact: true }).fill('Base'); await page.getByLabel('Parte 2', { exact: true }).fill('Copo')
await page.getByRole('button', { name: 'Salvar' }).click(); await toast('Produto cadastrado')

// pedido da Ana Paula: 1 Noel + 3 copos
const [cust] = await rest('customers', 'POST', { name: 'Ana Paula TESTE' })
const prods = await rest('products?select=id,name&name=like.*TESTE')
const pid = n => prods.find(p => p.name.startsWith(n)).id
const orderId = await rpc('save_order', { p: { customer_id: cust.id, items: [
  { product_id: pid('Papai'), name: 'Papai Noel', quantity: 1, unit_price: 49.9 },
  { product_id: pid('Copo'), name: 'Copo do Cruzeiro', quantity: 3, unit_price: 39.9 }] } })
await page.goto(BASE + `/gestor/pedidos/${orderId}`)
await page.locator('.part-card').first().waitFor()
const order = await page.locator('.part-card .part-name').allInnerTexts()
ok(order.join('|') === 'Parte branca|Parte vermelha|Parte preta|Parte cor de pele|Base|Copo', 'pedido lista as partes na ordem (subir funcionou)')
await page.getByText('0 de 6').waitFor({ timeout: 8000 }); ok(true, 'progresso 0 de 6')

// parte branca imprimindo na P2S
await page.locator('.part-card', { hasText: 'Parte branca' }).locator('.part-main').click()
await page.getByLabel('Impressora').selectOption('Bambu Lab P2S')
await shot('partes-02-dialogo')
await page.getByRole('button', { name: 'Salvar' }).click(); await toast('imprimindo na Bambu Lab P2S')
await page.locator('h1', { hasText: 'Em produção' }).waitFor()
ok(true, 'pedido passou para Em produção sozinho')
await page.locator('.part-card.part-imprimindo', { hasText: 'Parte branca' }).getByRole('button', { name: '✓ Pronta' }).click(); await toast('Parte branca: pronta')
await page.getByText('1 de 6').waitFor({ timeout: 8000 }); ok(true, 'progresso 1 de 6')

// parte avulsa
await page.locator('.parts-group', { hasText: 'Papai Noel' }).getByRole('button', { name: '+ parte' }).click(); await toast('Parte acrescentada')
await page.locator('.part-card', { hasText: 'Tampa' }).waitFor({ timeout: 8000 }); ok(true, 'parte avulsa aparece')

// impressora: base do copo na A1 mini (3 bases) ligada pelo menu Impressoras
await rpc('ingest_print_jobs', { p: [{ id: 'bambu:777', printer_name: 'A1-Mini', title: 'COPO DO CRUZEIRO _plate_4', status: 'imprimindo', started_at: new Date().toISOString(), planned_g: 0, used_g: 0, lines: [] }] })
await page.goto(BASE + '/gestor/impressoras')
await page.locator('.admin-row', { hasText: 'COPO DO CRUZEIRO' }).getByRole('button', { name: 'Ligar a pedido' }).click()
const opt = await page.getByLabel('Parte do pedido').locator('option', { hasText: 'Base' }).getAttribute('value')
await page.getByLabel('Parte do pedido').selectOption(opt)
ok(await page.getByLabel('Unidades nesta impressão').inputValue() === '3', 'sugere as 3 bases que faltam')
await page.getByRole('button', { name: 'Ligar', exact: true }).click(); await toast('Ligada ao pedido')
await page.locator('.admin-row', { hasText: 'COPO DO CRUZEIRO' }).getByText('Copo do Cruzeiro: Base').waitFor({ timeout: 8000 }); ok(true, 'impressão mostra o pedido ligado')
await shot('partes-03-impressora')

await page.goto(BASE + '/gestor/producao')
await page.getByText('A1-Mini').first().waitFor()
await page.locator('.admin-row', { hasText: 'A1-Mini' }).getByText('Copo do Cruzeiro · Base').waitFor({ timeout: 8000 }); ok(true, 'Produção: imprimindo agora mostra a base na A1-Mini')
await shot('partes-04-producao')

// impressão terminou: base pronta sozinha
await rpc('ingest_print_jobs', { p: [{ id: 'bambu:777', printer_name: 'A1-Mini', title: 'COPO DO CRUZEIRO _plate_4', status: 'concluida', started_at: new Date().toISOString(), ended_at: new Date().toISOString(), planned_g: 36, used_g: 36, lines: [] }] })
await page.goto(BASE + `/gestor/pedidos/${orderId}`)
await page.locator('.part-card.part-pronta', { hasText: 'Base' }).waitFor()
ok(true, 'impressão concluída deixou a base pronta')

// copo: 3 unidades, 2 prontas à mão
await page.locator('.part-card', { hasText: /^Copo/ }).locator('.part-main').click()
await page.locator('.modal').getByRole('button', { name: 'Aguardando', exact: true }).click()
await page.getByLabel('Unidades já prontas').fill('2')
await page.getByRole('button', { name: 'Salvar' }).click(); await toast('Copo: aguardando')
await page.locator('.part-card', { hasText: /^Copo/ }).getByText('2/3 prontas').waitFor({ timeout: 8000 }); ok(true, 'copo 2/3 prontas')
await shot('partes-05-pedido')

// lista de pedidos mostra o andamento
await page.goto(BASE + '/gestor/pedidos')
await page.locator('.admin-row', { hasText: 'Ana Paula TESTE' }).getByText('2 de 7').waitFor({ timeout: 8000 })
ok(true, 'lista de pedidos mostra 2 de 7 partes')
await shot('partes-06-lista')

// termina tudo e conclui
await page.goto(BASE + `/gestor/pedidos/${orderId}`)
for (const n of ['Parte vermelha', 'Parte preta', 'Parte cor de pele', 'Tampa']) {
  await page.locator('.part-card', { hasText: n }).locator('.part-main').click()
  await page.locator('.modal').getByRole('button', { name: 'Pronta', exact: true }).click()
  await page.getByRole('button', { name: 'Salvar' }).click(); await toast(`${n}: pronta`)
}
await page.locator('.part-card', { hasText: /^Copo/ }).locator('.part-main').click()
await page.locator('.modal').getByRole('button', { name: 'Pronta', exact: true }).click(); await page.getByRole('button', { name: 'Salvar' }).click(); await toast('Copo: pronta')
await page.getByRole('button', { name: 'Marcar pedido como Concluído' }).click()
await page.locator('h1', { hasText: 'Concluído' }).waitFor()
ok(true, 'todas prontas: botão conclui o pedido')

// editar o pedido não perde andamento
await page.goto(BASE + `/gestor/pedidos/${orderId}/editar`)
await page.getByRole('button', { name: /Salvar/ }).first().click()
await page.waitForURL(`**/gestor/pedidos/${orderId}`)
await page.getByText('7 de 7').waitFor({ timeout: 8000 })
ok(true, 'depois de editar continua 7 de 7')
ok(errors.length === 0, 'sem erros no console: ' + errors.join(' | '))
await browser.close()
console.log('E2E partes: TODOS OK')
