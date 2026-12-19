// E2E das impressoras (rodar DEPOIS de tests/e2e/filamentos.mjs, mesmo banco local).
// As funções do Cloudflare (/api/impressoras/*) são simuladas aqui: elas gravam no Supabase local
// com o login do administrador, como as funções reais fazem.
import { chromium } from 'playwright-core'
import fs from 'node:fs'
const BASE = 'http://127.0.0.1:5173'
const SUPA = 'http://127.0.0.1:54321'
const ANON = process.env.VITE_SUPABASE_ANON_KEY
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-proxy-server', '--no-sandbox'] })
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'pt-BR' })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push('pageerror: ' + e.message))
page.on('console', m => { if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text()) })
page.on('dialog', d => d.accept())
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const toast = async (txt) => { await page.locator('.toast', { hasText: txt }).first().waitFor({ timeout: 8000 }) }
const shot = (n) => page.screenshot({ path: `${shots}/${n}.png`, fullPage: true })
process.on('unhandledRejection', async e => { console.log('ERRO:', e.message.split('\n')[0]); console.log('console errors:', errors); try { await page.screenshot({ path: shots + '/FAIL.png', fullPage: true }) } catch {} process.exit(1) })
const modal = () => page.locator('.modal')
const rest = (auth, path, method, body) => fetch(`${SUPA}/rest/v1/${path}`, { method, headers: { apikey: ANON, Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => { const t = await r.text(); if (!r.ok) throw new Error(t); return t ? JSON.parse(t) : null })

const iso = (minAgo) => new Date(Date.now() - minAgo * 60_000).toISOString()
let tasks = [
  { id: 'bambu:900', printer_name: 'Bambu Lab P2S', title: 'Papai Noel x4', status: 'concluida', started_at: iso(180), ended_at: iso(60), planned_g: 100, used_g: 100,
    lines: [{ slot: 0, material: 'PLA', color_hex: 'D32F2F', grams: 70 }, { slot: 1, material: 'PLA Silk', color_hex: 'D4AF37', grams: 30 }] },
  { id: 'bambu:901', printer_name: 'Bambu Lab A1 mini', title: 'Teste falhou', status: 'falhou', started_at: iso(50), ended_at: iso(40), planned_g: 40, used_g: 8,
    lines: [{ slot: 0, material: 'PLA', color_hex: 'D32F2F', grams: 40 }] },
  { id: 'bambu:800', printer_name: 'Bambu Lab P2S', title: 'Antiga', status: 'concluida', started_at: iso(5000), ended_at: iso(4900), planned_g: 500, used_g: 500,
    lines: [{ slot: 0, material: 'PLA', color_hex: 'D32F2F', grams: 500 }] },
]
let loginStep = 0
await page.route('**/api/impressoras/**', async route => {
  const req = route.request(); const auth = req.headers()['authorization']; const body = req.postDataJSON() ?? {}
  if (req.url().endsWith('/bambu-login')) {
    if (body.password) { loginStep = 1; return route.fulfill({ json: { ok: true, need: 'code' } }) }
    if (body.code !== '123456') return route.fulfill({ status: 400, json: { ok: false, error: 'Código incorreto.' } })
    await rest(auth, 'printer_settings?id=eq.1', 'PATCH', { bambu_email: body.email, bambu_token: 'tok', bambu_connected_at: new Date().toISOString() })
    return route.fulfill({ json: { ok: true, connected: true } })
  }
  const res = await rest(auth, 'rpc/ingest_print_jobs', 'POST', { p: tasks })
  return route.fulfill({ json: { ok: true, fetched: tasks.length, ...res } })
})

await page.goto(BASE + '/gestor/login')
await page.getByLabel('E-mail').fill('admin@teste.local')
await page.getByLabel('Senha').fill('senha-teste-123')
await page.getByRole('button', { name: 'Entrar' }).click()
await page.waitForURL('**/gestor/dashboard')

const stock = async (color) => (await page.locator('.admin-row', { hasText: color }).locator('.stock-line strong').innerText())
await page.goto(BASE + '/gestor/filamentos')
const before = { vermelho: await stock('Vermelho'), dourado: await stock('Dourado') }
ok(before.vermelho === '2,86 kg' && before.dourado === '200 g', 'estoque inicial vindo do teste de filamentos')

// ---------- conectar a conta Bambu (com código por e-mail)
await page.goto(BASE + '/gestor/impressoras')
ok(await page.getByRole('button', { name: 'Baixar pelas impressoras' }).isDisabled(), 'sem conta Bambu não liga a baixa pelas impressoras')
await page.getByRole('button', { name: 'Conectar conta Bambu' }).click()
await modal().getByLabel('E-mail da conta Bambu').fill('brenner@teste.local')
await modal().getByLabel('Senha da conta Bambu').fill('segredo')
await modal().getByRole('button', { name: 'Conectar' }).click()
await modal().getByText('A Bambu enviou um código para brenner@teste.local').waitFor()
await modal().getByLabel('Código').fill('000000')
await modal().getByRole('button', { name: 'Confirmar código' }).click()
await modal().locator('.alert.error', { hasText: 'Código incorreto.' }).waitFor()
await modal().getByLabel('Código').fill('123456')
await modal().getByRole('button', { name: 'Confirmar código' }).click()
await toast('Conta Bambu conectada.')
await toast('Histórico atualizado (3 impressões lidas).')
await page.getByText('Papai Noel x4').waitFor()
ok(await page.locator('.admin-row', { hasText: 'Antiga' }).getByText('Só histórico').count() === 1, 'antes de ligar, tudo fica só no histórico')

// ---------- ligar baixa pelas impressoras a partir de 2 h atrás
const from = new Date(Date.now() - 120 * 60_000); from.setMinutes(from.getMinutes() - from.getTimezoneOffset())
await page.getByLabel('Contar impressões a partir de').fill(from.toISOString().slice(0, 16))
await page.getByRole('button', { name: 'Baixar pelas impressoras' }).click()
await toast('o estoque agora é baixado pelas impressões')
ok(await page.locator('.admin-row', { hasText: 'Antiga' }).getByText('Só histórico').count() === 1, 'impressão de antes da data continua só histórico')
ok(await page.locator('.admin-row', { hasText: 'Papai Noel x4' }).getByText('Só histórico').count() === 0, 'impressão depois da data conta')
await page.getByText('Cores sem filamento ligado (3)').waitFor()
ok(true, '3 cores pendentes (2 do Papai Noel + 1 da falha)')
await shot('imp-pendentes')

// ---------- ligar as cores
const row = page.locator('.admin-row', { hasText: 'Papai Noel x4' })
await row.locator('.print-line').first().locator('select').selectOption({ label: '3D Lab · PLA · Vermelho' })
await toast('Apliquei também em 2 outra(s)')
await row.locator('.print-line').nth(1).locator('select').selectOption({ label: 'Multifila · PLA Silk · Dourado' })
await toast('Filamento escolhido.')
await page.getByText('Cores sem filamento ligado').waitFor({ state: 'detached' })
ok(true, 'cores ligadas e lembradas para as outras impressões')
await shot('imp-ligadas')

await page.goto(BASE + '/gestor/filamentos')
ok(await stock('Vermelho') === '2,78 kg', 'vermelho: 2860 - 70 - 8 (falha proporcional) = 2,78 kg')
ok(await stock('Dourado') === '170 g', 'dourado: 200 - 30 = 170 g')

// ---------- nova impressão com a mesma cor já baixa sozinha na próxima leitura
tasks = [{ id: 'bambu:902', printer_name: 'Bambu Lab P2S', title: 'Nova', status: 'concluida', started_at: iso(30), ended_at: iso(5), planned_g: 20, used_g: 20,
  lines: [{ slot: 0, material: 'PLA', color_hex: 'D32F2F', grams: 20 }] }]
await page.goto(BASE + '/gestor/impressoras')
await page.getByRole('button', { name: 'Atualizar agora' }).click()
await toast('Histórico atualizado (1 impressões lidas).')
await page.goto(BASE + '/gestor/filamentos')
ok(await stock('Vermelho') === '2,76 kg', 'cor já conhecida baixa sozinha')
ok(await page.locator('.admin-row', { hasText: 'Vermelho' }).getByRole('button', { name: 'Histórico' }).count() === 1, 'histórico disponível')
await page.locator('.admin-row', { hasText: 'Vermelho' }).getByRole('button', { name: 'Histórico' }).click()
await modal().getByText('Impressão com falha: Teste falhou (Bambu Lab A1 mini)').waitFor()
ok(true, 'histórico mostra a impressão com falha e a impressora')
await modal().getByRole('button', { name: 'Fechar' }).click()

// ---------- pedido novo não baixa mais, só mostra estimativa
await page.goto(BASE + '/gestor/pedidos/novo')
await page.getByLabel('Cliente *').selectOption({ label: 'Cliente Filamento' })
await page.getByLabel('Produto').first().selectOption({ label: 'Papai Noel Teste (R$ 29,90)' })
await page.getByLabel('Qtd.').first().fill('2')
await page.getByRole('button', { name: 'Salvar pedido' }).click()
await toast('Pedido criado')
await page.getByRole('button', { name: 'Em produção', exact: true }).click()
await toast('Em produção')
await page.getByRole('heading', { name: 'Filamento estimado' }).waitFor()
ok(await page.locator('tr', { hasText: '3D Lab · PLA · Vermelho' }).getByText('80 g').count() === 1, 'estimativa 2 x 40 g')
await shot('imp-pedido-estimativa')
await page.goto(BASE + '/gestor/filamentos')
ok(await stock('Vermelho') === '2,76 kg', 'pedido em produção não baixou com impressoras ligadas')

// ---------- Kobra X: impressão registrada à mão
await page.goto(BASE + '/gestor/impressoras')
await page.getByRole('button', { name: '+ Registrar impressão' }).click()
await modal().getByLabel('O que foi impresso').fill('Vaso Kobra')
await modal().getByLabel('Filamento').selectOption({ label: '3D Lab · PLA · Vermelho' })
await modal().getByLabel('Gramas').fill('50')
await modal().getByRole('button', { name: 'Registrar' }).click()
await toast('Impressão registrada.')
await page.locator('.admin-row', { hasText: 'Vaso Kobra' }).getByText('Anycubic Kobra X').waitFor()
await shot('imp-kobra')
await page.goto(BASE + '/gestor/filamentos')
ok(await stock('Vermelho') === '2,71 kg', 'Kobra X registrada à mão baixa 50 g')
await page.goto(BASE + '/gestor/impressoras')
await page.locator('.admin-row', { hasText: 'Vaso Kobra' }).getByRole('button', { name: 'Excluir' }).click()
await toast('Impressão excluída.')
await page.goto(BASE + '/gestor/filamentos')
ok(await stock('Vermelho') === '2,76 kg', 'excluir a impressão devolve o filamento')

ok(errors.length === 0, 'sem erros no console ' + JSON.stringify(errors))
await browser.close()
console.log('TODOS_OS_TESTES_PASSARAM')
