// E2E do lucro real por pedido e do relatório semanal (banco local recém-resetado: tests/e2e/reset-local.sh).
import { chromium } from 'playwright-core'
import fs from 'node:fs'
const BASE = 'http://127.0.0.1:5173'
const SUPA = 'http://127.0.0.1:54321'
const ANON = process.env.VITE_SUPABASE_ANON_KEY
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-proxy-server', '--no-sandbox'] })
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'pt-BR', permissions: ['clipboard-read', 'clipboard-write'] })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push('pageerror: ' + e.message))
page.on('console', m => { if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text()) })
page.on('dialog', d => d.accept())
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const toast = async (txt) => { await page.locator('.toast', { hasText: txt }).first().waitFor({ timeout: 8000 }) }
const shot = (n) => page.screenshot({ path: `${shots}/${n}.png`, fullPage: true })
process.on('unhandledRejection', async e => { console.log('ERRO:', e.message.split('\n')[0]); console.log(errors); await shot('FAIL'); process.exit(1) })
let auth = ''
const pick = async (sel, re) => { await sel.locator('option', { hasText: re }).first().waitFor({ state: 'attached' }); const v = await sel.locator('option').evaluateAll((os, src) => os.find(o => new RegExp(src).test(o.textContent))?.value, re.source); await sel.selectOption(v) }
const rpc = (fn, body) => fetch(`${SUPA}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: ANON, Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  .then(async r => { const t = await r.text(); if (!r.ok) throw new Error(t); return t ? JSON.parse(t) : null })
const rest = (path, method = 'GET', body) => fetch(`${SUPA}/rest/v1/${path}`, { method, headers: { apikey: ANON, Authorization: auth, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: body && JSON.stringify(body) })
  .then(async r => { const t = await r.text(); if (!r.ok) throw new Error(t); return t ? JSON.parse(t) : null })

await page.goto(BASE + '/gestor/login')
await page.getByLabel('E-mail').fill('admin@teste.local'); await page.getByLabel('Senha').fill('senha-teste-123')
await page.getByRole('button', { name: 'Entrar' }).click(); await page.waitForURL('**/dashboard')
auth = 'Bearer ' + await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.endsWith('-auth-token')) return JSON.parse(localStorage[k]).access_token })

// configuração de custos, filamento com compra, produto com 2 partes, 2 pedidos
await rest('business_settings?id=eq.1', 'PATCH', { filament_price_kg: 100, printer_power_w: 150, energy_price_kwh: 1, printer_price: 5000, printer_life_hours: 5000 })
const [verm] = await rest('filaments', 'POST', { brand: '3D Lab', material: 'PLA', color: 'Vermelho' })
await rpc('register_filament_purchase', { p_filament: verm.id, p_grams: 1000, p_cost: 80, p_to_cash: false })
const [noel] = await rest('products', 'POST', { name: 'Papai Noel', price: 49.9 })
await rest('product_parts', 'POST', [{ product_id: noel.id, position: 1, name: 'Vermelha', filament_id: verm.id }, { product_id: noel.id, position: 2, name: 'Branca', filament_id: null }])
await rest('pricing_calcs', 'POST', { title: 'Papai Noel', product_id: noel.id, filament_g: 60, filament_price_kg: 100 })
const [ana] = await rest('customers', 'POST', { name: 'Ana Paula' })
const [bia] = await rest('customers', 'POST', { name: 'Beatriz' })
const oa = await rpc('save_order', { p: { customer_id: ana.id, items: [{ product_id: noel.id, name: 'Papai Noel', quantity: 2, unit_price: 49.9 }] } })
await rpc('save_order', { p: { customer_id: bia.id, items: [{ product_id: noel.id, name: 'Papai Noel', quantity: 1, unit_price: 49.9 }] } })
const orderA = typeof oa === 'string' ? oa : oa.id ?? oa
const t = (min) => new Date(Date.now() - min * 60000).toISOString()

// pedido sem impressão: lucro estimado
await page.goto(`${BASE}/gestor/pedidos/${orderA}`)
await page.getByRole('heading', { name: /Lucro do pedido/ }).waitFor()
ok(await page.locator('.panel', { hasText: 'Lucro do pedido' }).getByText('estimado').count() > 0, 'sem impressão: lucro estimado pela Precificação')
ok(await page.locator('.panel', { hasText: 'Lucro do pedido' }).getByText('R$ 87,80').count() > 0, 'lucro estimado 99,80 - 12,00')

// impressora imprime a parte vermelha (ligada pela tela Impressoras) e termina
const line = (hex, g) => [{ slot: 0, material: 'PLA', color_hex: hex, grams: g }]
await rpc('ingest_print_jobs', { p: [{ id: 'bambu:e1', printer_name: 'P2S', title: 'Noel vermelho x2', status: 'imprimindo', started_at: t(180), planned_g: 40, used_g: 0, lines: line('AA0000', 40) }] })
await page.goto(BASE + '/gestor/impressoras')
await page.locator('.admin-row', { hasText: 'Noel vermelho x2' }).getByRole('button', { name: 'Ligar a pedido' }).click()
await pick(page.getByLabel('Parte do pedido'), /Ana Paula · Papai Noel: Vermelha/)
await page.getByRole('button', { name: 'Ligar', exact: true }).click(); await toast('Ligada ao pedido')
await rpc('ingest_print_jobs', { p: [{ id: 'bambu:e1', printer_name: 'P2S', title: 'Noel vermelho x2', status: 'concluida', started_at: t(180), ended_at: t(60), planned_g: 40, used_g: 40, lines: line('AA0000', 40) }] })
const [l1] = await rest('print_job_lines?job_id=eq.bambu:e1')
await rpc('set_print_line_filament', { p_line: l1.id, p_filament: verm.id, p_remember: true })
// parte branca falha na metade (sem ligar antes)
await rpc('ingest_print_jobs', { p: [{ id: 'bambu:e2', printer_name: 'A1 Mini', title: 'Noel branco x2', status: 'falhou', started_at: t(50), ended_at: t(20), planned_g: 20, used_g: 10, lines: line('FAFAFA', 20) }] })

await page.goto(BASE + '/gestor/impressoras')
const failRow = page.locator('.admin-row', { hasText: 'Noel branco x2' })
await failRow.getByText(/custo R\$\s1,58/).waitFor({ timeout: 8000 }); ok(true, 'impressão mostra o custo (10 g + 30 min)')
await failRow.getByRole('button', { name: 'Custo para pedido' }).click()
await pick(page.locator('.modal select'), /Ana Paula/)
await page.getByRole('button', { name: 'Ligar', exact: true }).click(); await toast('Custo ligado ao pedido')
await failRow.getByText(/Custo no pedido nº \d+ · Ana Paula/).waitFor({ timeout: 8000 }); ok(true, 'impressão mostra o pedido do custo')
await shot('lucro-01-impressoras')

await page.goto(`${BASE}/gestor/pedidos/${orderA}`)
const panel = page.locator('.panel', { hasText: 'Lucro do pedido' })
await panel.getByText('real', { exact: true }).waitFor()
ok(await panel.getByText('R$ 7,08').count() > 0, 'custo real 5,50 + 1,58')
ok(await panel.getByText('R$ 92,72').count() > 0, 'lucro real 99,80 - 7,08')
ok(await panel.getByText(/1 impressão\(ões\) · 10 g/).count() > 0, 'falha aparece no custo')
await panel.screenshot({ path: `${shots}/lucro-02-pedido.png` })
await shot('lucro-02-pedido-inteiro')

// relatório semanal
await page.goto(BASE + '/gestor/relatorio')
await page.getByRole('heading', { name: 'Relatório semanal' }).waitFor()
await page.getByText('Mais vendidos').waitFor()
ok(await page.locator('.bar-row', { hasText: 'Papai Noel' }).getByText('3 un.').count() > 0, 'mais vendidos: Papai Noel 3 un.')
ok(await page.locator('.stat', { hasText: 'Vendido' }).getByText('R$ 149,70').count() > 0, 'vendas da semana')
ok(await page.locator('.stat', { hasText: 'Falhas' }).getByText('10 g').count() > 0, 'filamento: falhas')
ok(await page.locator('.stat', { hasText: 'A receber' }).getByText('R$ 149,70').count() > 0, 'contas a receber')
await page.getByRole('button', { name: 'Copiar resumo' }).click(); await toast('Resumo copiado')
const txt = await page.evaluate(() => navigator.clipboard.readText())
ok(txt.includes('Relatório da semana') && txt.includes('Papai Noel: 3 un.'), 'resumo para WhatsApp')
await shot('lucro-03-relatorio')
await page.getByRole('button', { name: '← Semana anterior' }).click()
await page.getByText('Nenhuma venda nesta semana.').waitFor()
ok(true, 'semana anterior vazia')

ok(errors.length === 0, 'sem erros no console: ' + errors.join(' | '))
await browser.close()
console.log('TODOS os testes E2E de lucro passaram')
