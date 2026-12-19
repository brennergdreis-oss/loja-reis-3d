// E2E da confirmação dos envios da Kobra X (rodar depois de impressoras.mjs e de mandar
// envios com tools/kobra-x/kobra_sync.py para o Supabase local).
import { chromium } from 'playwright-core'
const BASE = 'http://127.0.0.1:5173'
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-proxy-server', '--no-sandbox'] })
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'pt-BR' })).newPage()
const errors = []
page.on('pageerror', e => errors.push('pageerror: ' + e.message))
page.on('console', m => { if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text()) })
let promptAnswer = '50'
page.on('dialog', d => d.type() === 'prompt' ? d.accept(promptAnswer) : d.accept())
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const toast = async (txt) => { await page.locator('.toast', { hasText: txt }).first().waitFor({ timeout: 8000 }) }
process.on('unhandledRejection', async e => { console.log('ERRO:', e.message.split('\n')[0]); console.log(errors); await page.screenshot({ path: '/tmp/e2e-shots/FAIL.png', fullPage: true }); process.exit(1) })
await page.goto(BASE + '/gestor/login')
await page.getByLabel('E-mail').fill('admin@teste.local'); await page.getByLabel('Senha').fill('senha-teste-123')
await page.getByRole('button', { name: 'Entrar' }).click(); await page.waitForURL('**/dashboard')
const stock = async (color) => (await page.locator('.admin-row', { hasText: color }).locator('.stock-line strong').innerText())
await page.goto(BASE + '/gestor/filamentos'); const before = await stock('Vermelho')

await page.goto(BASE + '/gestor/impressoras')
await page.getByText('Kobra X: confirme o que foi impresso (2)').waitFor()
ok(await page.locator('.sidebar .nav-badge').last().innerText() === '2', 'menu avisa 2 envios para confirmar')
await page.screenshot({ path: '/tmp/e2e-shots/kobra-confirmar.png', fullPage: true })
const row = page.locator('.admin-row', { hasText: 'Object_3_A_plate(05)' })
await row.locator('.print-line').nth(0).locator('select').selectOption({ label: '3D Lab · PLA · Vermelho' })
await toast('Filamento escolhido.')
await row.locator('.print-line').nth(1).locator('select').selectOption({ label: '3D Lab · PLA · Vermelho' })
await toast('Filamento escolhido.')
await page.goto(BASE + '/gestor/filamentos')
ok(await stock('Vermelho') === before, 'ligar cor de envio a confirmar não baixa')
await page.goto(BASE + '/gestor/impressoras')
await page.locator('.admin-row', { hasText: 'Object_3_A_plate(05)' }).getByRole('button', { name: 'Falhou' }).click()
await toast('Impressão confirmada.')
await page.locator('.admin-row', { hasText: 'Body & Eyes(01)' }).getByRole('button', { name: 'Não imprimi' }).click()
await toast('Envio apagado.')
await page.getByText('Kobra X: confirme').waitFor({ state: 'detached' })
await page.goto(BASE + '/gestor/filamentos')
ok(await stock('Vermelho') === '2,67 kg', `falha em 50% (2757 - 84,66 g) baixa metade de 169,31 g (${before} -> ${await stock('Vermelho')})`)
await page.goto(BASE + '/gestor/impressoras')
await page.getByRole('button', { name: 'Gerar chave nova' }).click()
await page.getByText('Chave do programa').waitFor()
ok(true, 'gera chave nova')
await page.screenshot({ path: '/tmp/e2e-shots/kobra-chave.png', fullPage: true })
ok(errors.length === 0, 'sem erros no console ' + JSON.stringify(errors))
await browser.close()
console.log('TODOS_OS_TESTES_PASSARAM')
