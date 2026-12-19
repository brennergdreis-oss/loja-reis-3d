// E2E dos marketplaces (banco local recém-resetado: tests/e2e/reset-local.sh; Vite em 127.0.0.1:5173).
import { chromium } from 'playwright-core'
import fs from 'node:fs'
const BASE = 'http://127.0.0.1:5173'
const SUPA = 'http://127.0.0.1:54321'
const ANON = process.env.VITE_SUPABASE_ANON_KEY
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-proxy-server', '--no-sandbox'] })
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'pt-BR' })).newPage()
const errors = []
page.on('pageerror', e => errors.push('pageerror: ' + e.message))
page.on('console', m => { if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text()) })
page.on('dialog', d => d.accept())
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const toast = async (txt) => { await page.locator('.toast', { hasText: txt }).first().waitFor({ timeout: 8000 }) }
const txt = (loc) => loc.innerText().then(t => t.replace(/\s+/g, ' '))
const shot = (n) => page.screenshot({ path: `${shots}/${n}.png`, fullPage: true })
process.on('unhandledRejection', async e => { console.log('ERRO:', e.message.split('\n')[0]); console.log(errors); await shot('FAIL'); process.exit(1) })
let auth = ''
const rest = (path, method = 'GET', body) => fetch(`${SUPA}/rest/v1/${path}`, { method, headers: { apikey: ANON, Authorization: auth, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: body && JSON.stringify(body) })
  .then(async r => { const t = await r.text(); if (!r.ok) throw new Error(t); return t ? JSON.parse(t) : null })

await page.goto(BASE + '/gestor/login')
await page.getByLabel('E-mail').fill('admin@teste.local'); await page.getByLabel('Senha').fill('senha-teste-123')
await page.getByRole('button', { name: 'Entrar' }).click(); await page.waitForURL('**/dashboard')
auth = 'Bearer ' + await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.endsWith('-auth-token')) return JSON.parse(localStorage[k]).access_token })

// produto com custo em Precificação (50 g x R$ 100/kg = R$ 5)
const [prod] = await rest('products', 'POST', { name: 'Árvore Tricô TESTE', price: 29.90 })
await rest('pricing_calcs', 'POST', { title: 'Árvore', product_id: prod.id, filament_g: 50, filament_price_kg: 100 })

await page.getByRole('link', { name: 'Marketplaces' }).click()
await page.getByRole('heading', { name: 'Marketplaces' }).waitFor()
for (const n of ['Mercado Livre', 'Shopee', 'TikTok Shop']) { await page.locator('.chips .chip', { hasText: n }).waitFor(); ok(true, `aba ${n}`) }
await page.getByText('não informado (os cálculos usam 0%)').waitFor(); ok(true, 'avisa imposto não informado')
await page.getByRole('button', { name: 'Alterar' }).click()
await page.getByRole('button', { name: 'Anexo I, comércio: 4%' }).click()
await page.getByRole('button', { name: 'Salvar', exact: true }).click(); await toast('Imposto salvo')
await page.getByText('Imposto sobre as vendas: 4%').waitFor(); ok(true, 'imposto 4% salvo')

// Mercado Livre: tipos e categorias vêm das regras
await page.getByLabel('Produto *').selectOption({ label: 'Árvore Tricô TESTE (R$ 29,90)' })
await page.getByLabel('Tipo de anúncio').selectOption('Clássico')
await page.getByLabel('Categoria (tipo de produto)').selectOption('Casa, Móveis e Decoração')
await page.locator('.result .kv', { hasText: 'Tarifa do Mercado Livre' }).getByText('R$ 10,09').waitFor(); ok(true, 'ML Clássico: tarifa R$ 10,09 em R$ 29,90')
await shot('mkt-01-ml')

// Shopee: simula, sugere preço e salva o anúncio
await page.locator('.chips .chip', { hasText: 'Shopee' }).click()
await page.getByLabel('Produto *').selectOption({ label: 'Árvore Tricô TESTE (R$ 29,90)' })
await page.getByLabel('Embalagem e outros (R$)').fill('1')
const res = page.locator('.result')
await res.locator('.kv', { hasText: 'Tarifa do Shopee' }).getByText('R$ 10,48').waitFor(); ok(true, 'Shopee tarifa R$ 10,48')
ok(await res.locator('.kv', { hasText: 'Lucro' }).first().innerText().then(t => t.includes('12,22')), 'lucro R$ 12,22')
ok(await res.getByText('R$ 45,90').count() === 1, 'preço sugerido R$ 45,90 (igual ao banco)')
await page.getByRole('button', { name: 'Usar este preço' }).click()
ok(await page.getByLabel('Preço na plataforma (R$) *').inputValue() === '45,9', 'aplica preço sugerido')
await page.getByLabel('ID do anúncio na plataforma').fill('SHP-777')
await page.getByRole('button', { name: 'Salvar anúncio' }).click(); await toast('Anúncio salvo')
const row = page.locator('table tr', { hasText: 'Árvore Tricô TESTE' })
await row.waitFor(); ok(await txt(row).then(t => t.includes('45,90') && t.includes('SHP-777')), 'anúncio na tabela')
await shot('mkt-02-shopee')

// Taxas: testar e criar regra
await page.getByRole('button', { name: 'Taxas' }).click()
await page.getByText('Comissão até R$ 79,99').waitFor(); ok(true, 'regras da Shopee listadas')
await page.getByRole('button', { name: '+ Regra' }).click()
await page.getByLabel('Nome *').fill('Taxa extra TESTE'); await page.getByLabel('Valor fixo por unidade (R$)').fill('3')
await page.getByRole('button', { name: 'Salvar' }).click()
await page.getByText('Taxa extra TESTE').waitFor()
ok(await page.locator('.inline-form').innerText().then(t => t.replace(/\s/g, ' ').includes('R$ 13,48')), 'teste soma a nova regra')
await page.locator('tr', { hasText: 'Taxa extra TESTE' }).getByRole('button', { name: 'Excluir' }).click()
await page.getByText('Taxa extra TESTE').waitFor({ state: 'detached' }); ok(true, 'regra excluída')

// Pedidos: simula a importação (o servidor chama esta função após ler a API)
const [shopee] = await rest('marketplaces?slug=eq.shopee&select=id')
await rest('rpc/marketplace_ingest_orders', 'POST', { p_marketplace: shopee.id, p: [{ external_id: '2612190001', status: 'pago', buyer: { ref: '55', name: 'Maria Shopee TESTE' }, address: 'Rua A, 10 - BH', fee: 21.09,
  items: [{ external_item_id: 'SHP-777', title: 'Árvore de Natal Tricô', quantity: 1, unit_price: 45.90 }] }] })
await page.getByRole('button', { name: 'Pedidos' }).click()
const orow = page.locator('table tr', { hasText: '2612190001' })
await orow.waitFor(); ok(await txt(orow).then(t => t.includes('Maria Shopee TESTE') && t.includes('Aguardando') && t.includes('45,90')), 'pedido importado aparece')
await orow.getByRole('button', { name: 'Registrar' }).click()
ok(await page.getByLabel('Tarifa descontada (R$)').inputValue() === '21,09', 'tarifa da plataforma preenchida')
await page.getByText('Você recebe: R$ 24,81').waitFor(); ok(true, 'mostra o líquido')
await page.getByRole('button', { name: 'Registrar repasse' }).click()
await orow.getByText(/recebido/).waitFor(); ok(true, 'repasse registrado')
await shot('mkt-03-pedidos')
await orow.getByRole('link').first().click()
await page.getByText('Envio pela plataforma').first().waitFor(); ok(true, 'pedido em Pedidos com envio pela plataforma')
await page.goto(BASE + '/gestor/caixa'); await page.getByText(/Tarifa Shopee - pedido/).first().waitFor(); ok(true, 'tarifa no fluxo de caixa')

// Conta e conexão
await page.goto(BASE + '/gestor/marketplaces')
await page.getByRole('button', { name: 'Conta e conexão' }).click()
await page.getByText('developers.mercadolivre.com.br', { exact: false }).waitFor(); ok(true, 'passo a passo do app do ML')
ok((await page.getByLabel('Endereço de retorno (Redirect URL)').inputValue()).endsWith('/gestor/marketplaces/retorno'), 'endereço de retorno preenchido')
await page.getByLabel('App ID (client_id)').fill('123456')
await page.getByLabel('Chave secreta (client_secret)').fill('segredo-teste')
await page.getByRole('button', { name: 'Salvar' }).first().click(); await toast('Dados salvos')
await page.getByPlaceholder('Guardada. Preencha só para trocar.').waitFor(); ok(true, 'chave secreta guardada sem reaparecer na tela')
await shot('mkt-04-conta')
await page.goto(BASE + '/gestor/marketplaces/retorno?error=access_denied')
await page.getByText('access_denied').waitFor(); ok(true, 'retorno sem código mostra o erro')

// outra plataforma (manual)
await page.goto(BASE + '/gestor/marketplaces')
await page.getByRole('button', { name: '+ Plataforma' }).click()
await page.getByLabel('Nome *').fill('Elo7'); await page.getByRole('button', { name: 'Criar' }).click()
await page.locator('.chips .chip', { hasText: 'Elo7' }).waitFor(); ok(true, 'nova plataforma criada')
await page.getByText('não tem integração automática').waitFor(); ok(true, 'manual: sem botão de conexão')

// intruso (não admin) não lê nada
const login = await fetch(`${SUPA}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'intruso@teste.local', password: 'senha-teste-123' }) }).then(r => r.json())
auth = 'Bearer ' + login.access_token
ok((await rest('marketplaces?select=app_secret')).length === 0, 'intruso não vê credenciais')
ok((await rest('marketplace_listings_v?select=id')).length === 0, 'intruso não vê anúncios')
ok(errors.length === 0, 'sem erros no console: ' + errors.join(' | '))
await browser.close()
console.log('TODOS os testes E2E de marketplaces passaram')
