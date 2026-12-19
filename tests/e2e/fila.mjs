// E2E da fila de produção por cor (banco local recém-resetado: tests/e2e/reset-local.sh).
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
page.on('dialog', d => d.accept())
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const toast = async (txt) => { await page.locator('.toast', { hasText: txt }).first().waitFor({ timeout: 8000 }) }
process.on('unhandledRejection', async e => { console.log('ERRO:', e.message.split('\n')[0]); console.log(errors); await page.screenshot({ path: shots + '/FAIL.png', fullPage: true }); process.exit(1) })
let auth = ''
const call = (path, method = 'GET', body) => fetch(`${SUPA}/rest/v1/${path}`, { method, headers: { apikey: ANON, Authorization: auth, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: body && JSON.stringify(body) })
  .then(async r => { const t = await r.text(); if (!r.ok) throw new Error(t); return t ? JSON.parse(t) : null })

await page.goto(BASE + '/gestor/login')
await page.getByLabel('E-mail').fill('admin@teste.local'); await page.getByLabel('Senha').fill('senha-teste-123')
await page.getByRole('button', { name: 'Entrar' }).click(); await page.waitForURL('**/dashboard')
auth = 'Bearer ' + await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.endsWith('-auth-token')) return JSON.parse(localStorage[k]).access_token })

const [branco, vermelho, preto] = await call('filaments', 'POST', [
  { brand: '3D Lab', material: 'PLA', color: 'Branco' }, { brand: '3D Lab', material: 'PLA', color: 'Vermelho' }, { brand: '3D Lab', material: 'PLA', color: 'Preto' }])
await call('filament_moves', 'POST', [{ filament_id: branco.id, kind: 'ajuste', grams: 800 }, { filament_id: vermelho.id, kind: 'ajuste', grams: 150 }])
const [noel, bola] = await call('products', 'POST', [{ name: 'Papai Noel F', price: 50 }, { name: 'Bola de Natal F', price: 10 }])
await call('product_parts', 'POST', [
  { product_id: noel.id, position: 1, name: 'Parte branca', filament_id: branco.id },
  { product_id: noel.id, position: 2, name: 'Parte vermelha', filament_id: vermelho.id },
  { product_id: noel.id, position: 3, name: 'Parte preta', filament_id: null }])
await call('product_filaments', 'POST', [{ product_id: bola.id, filament_id: vermelho.id, grams: 12 }])
const [c1, c2] = await call('customers', 'POST', [{ name: 'Ana Fila' }, { name: 'Bia Fila' }])
const save = (p) => call('rpc/save_order', 'POST', { p })
const in3 = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10)
const in9 = new Date(Date.now() + 9 * 86400_000).toISOString().slice(0, 10)
await save({ customer_id: c1.id, due_date: in9, items: [{ product_id: noel.id, name: 'Papai Noel', quantity: 1, unit_price: 50 }] })
await save({ customer_id: c2.id, due_date: in3, items: [{ product_id: noel.id, name: 'Papai Noel', quantity: 2, unit_price: 50 }, { product_id: bola.id, name: 'Bola de Natal', quantity: 4, unit_price: 10 }] })

await page.goto(BASE + '/gestor/producao')
await page.getByRole('heading', { name: 'Fila por cor' }).waitFor()
const heads = await page.locator('.queue-group .production-head > strong').allInnerTexts()
ok(heads.length === 3, 'três grupos: branco, vermelho e sem cor')
ok(heads[2] === 'Cor não definida', 'sem cor fica por último')
const red = page.locator('.queue-group', { hasText: 'Vermelho' })
ok((await red.locator('li').count()) === 3, 'vermelho junta 2 pedidos + bola pela ficha (3 partes)')
ok(await red.getByText('Estoque baixo').count() === 1, 'avisa estoque baixo do vermelho')
ok((await page.locator('.panel.highlight').innerText()).includes('Vermelho') || (await page.locator('.panel.highlight').innerText()).includes('Branco'), 'mostra o próximo')
ok((await page.locator('.queue-group').first().locator('li').first().innerText()).includes('nº 2'), 'pedido com prazo mais próximo vem primeiro')
await page.screenshot({ path: shots + '/fila-01.png', fullPage: true })

await red.getByRole('button', { name: 'Imprimir este grupo' }).click()
await page.locator('.modal').getByLabel(/Bola de Natal/).uncheck()
await page.locator('.modal').getByLabel('Impressora').selectOption('Bambu Lab P2S')
await page.screenshot({ path: shots + '/fila-02.png', fullPage: true })
await page.getByRole('button', { name: 'Começar' }).click(); await toast('2 partes imprimindo na Bambu Lab P2S')
await page.locator('.admin-row', { hasText: 'Bambu Lab P2S' }).first().waitFor()
ok(await page.locator('.admin-row', { hasText: 'Bambu Lab P2S' }).count() === 2, 'as 2 partes vermelhas aparecem imprimindo agora')
ok((await page.locator('.queue-group', { hasText: 'Vermelho' }).locator('li').count()) === 1, 'no grupo vermelho sobra só a bola')
ok((await page.locator('.queue-group .production-head', { hasText: 'Branco' }).innerText()).length > 0, 'branco continua na fila')
ok(errors.length === 0, 'sem erros no console: ' + errors.join(' | '))
await page.screenshot({ path: shots + '/fila-03.png', fullPage: true })
await browser.close()
console.log('E2E fila: TODOS OK')
