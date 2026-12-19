// E2E dos avisos automáticos no WhatsApp (banco local + `wrangler pages dev` em :8788 para rodar as funções).
// Sem acesso à Meta aqui: o envio falha e o aviso fica "Falhou" com o motivo, o que testa o caminho inteiro.
import { chromium } from 'playwright-core'
import fs from 'node:fs'
const BASE = process.env.BASE ?? 'http://127.0.0.1:8788'
const SUPA = 'http://127.0.0.1:54321'
const ANON = process.env.VITE_SUPABASE_ANON_KEY
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-proxy-server', '--no-sandbox'] })
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'pt-BR' })).newPage()
const errors = []
page.on('pageerror', e => errors.push('pageerror: ' + e.message))
page.on('dialog', d => d.accept())
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const shot = (n) => page.screenshot({ path: `${shots}/${n}.png`, fullPage: true })
process.on('unhandledRejection', async e => { console.log('ERRO:', e.message.split('\n')[0]); console.log(errors); await shot('FAIL'); process.exit(1) })
let auth = ''
const call = (path, method = 'GET', body) => fetch(`${SUPA}/rest/v1/${path}`, { method, headers: { apikey: ANON, Authorization: auth, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: body && JSON.stringify(body) })
  .then(async r => { const t = await r.text(); if (!r.ok) throw new Error(t); return t ? JSON.parse(t) : null })
const wait = async (fn, msg, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return; await page.waitForTimeout(500) } throw new Error('tempo esgotado: ' + msg) }

await page.goto(BASE + '/gestor/login')
await page.getByLabel('E-mail').fill('admin@teste.local'); await page.getByLabel('Senha').fill('senha-teste-123')
await page.getByRole('button', { name: 'Entrar' }).click(); await page.waitForURL('**/dashboard')
auth = 'Bearer ' + await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.endsWith('-auth-token')) return JSON.parse(localStorage[k]).access_token })
await call('whatsapp_settings?id=eq.1', 'PATCH', { access_token: 'EAAteste', phone_number_id: '123', waba_id: '456' })

// liga os avisos
await page.goto(BASE + '/gestor/atendimento/configurar')
await page.getByText('Avisar o cliente quando o pedido entrar em produção').click()
await page.getByText('Me lembrar no WhatsApp quando um filamento').click()
await page.getByRole('button', { name: 'Só salvar' }).click()
await page.locator('.toast', { hasText: 'Informe o seu número' }).waitFor()
ok(true, 'pede o número antes de ligar o lembrete')
await page.getByLabel('Seu WhatsApp para os lembretes').fill('(31) 97777-0000')
await page.getByRole('button', { name: 'Só salvar' }).click()
await page.locator('.toast', { hasText: 'Configurações salvas' }).waitFor()
const s = (await call('whatsapp_settings?id=eq.1&select=notify_customers,notify_stock,owner_phone'))[0]
ok(s.notify_customers && s.notify_stock && s.owner_phone === '5531977770000', 'configuração salva no banco')
await shot('avisos-01-config')

// pedido: muda para Em produção pelo Gestor
const [cu] = await call('customers', 'POST', { name: 'Clara Teste Aviso', whatsapp: '(31) 96666-1111' })
const orderId = await call('rpc/save_order', 'POST', { p: { customer_id: cu.id, delivery_method: 'retira_local', items: [{ name: 'Rena', quantity: 1, unit_price: 19.9 }] } })
  .catch(() => call('rpc/save_order', 'POST', { p_data: { customer_id: cu.id, items: [{ name: 'Rena', quantity: 1, unit_price: 19.9 }] } }))
const oid = typeof orderId === 'string' ? orderId : (await call(`orders?customer_id=eq.${cu.id}&select=id`))[0].id
await page.goto(BASE + `/gestor/pedidos/${oid}`)
await page.getByText('Avisar este cliente quando o pedido entrar em produção').waitFor()
await page.getByRole('button', { name: 'Em produção' }).click()
await wait(async () => (await call(`wa_notifications?order_id=eq.${oid}&select=status`))[0]?.status === 'falhou', 'aviso processado pelo servidor')
const n1 = (await call(`wa_notifications?order_id=eq.${oid}&select=status,error,to_wa,body`))[0]
console.log('   aviso:', n1)
ok(n1.to_wa === '5531966661111' && /Modelo "pedido_em_producao"/.test(n1.error), 'sem modelo aprovado: falha com o motivo')
ok(n1.body.startsWith('Olá, Clara! Seu pedido nº'), 'texto montado com o primeiro nome')
await page.locator('.panel', { hasText: 'Avisos no WhatsApp' }).getByText('Falhou').waitFor()
await shot('avisos-02-pedido')

// cliente conversou nas últimas 24h: tenta como texto comum (a rede bloqueia a Meta aqui)
await call('wa_conversations', 'POST', { wa_id: '5531966661111', last_customer_at: new Date().toISOString() })
await page.locator('.panel', { hasText: 'Avisos no WhatsApp' }).getByRole('button', { name: 'Tentar de novo' }).click()
await wait(async () => { const r = (await call(`wa_notifications?order_id=eq.${oid}&select=status,via`))[0]; return r.status === 'falhou' && r.via === 'texto' }, 'segunda tentativa como texto')
ok(true, 'janela aberta: tenta como mensagem comum')

// lembrete de filamento
const [fil] = await call('filaments', 'POST', { brand: 'E2E', material: 'PLA', color: 'Verde' })
await call('rpc/register_filament_purchase', 'POST', { p_filament: fil.id, p_grams: 250, p_to_cash: false })
await page.goto(BASE + '/gestor/filamentos')
await wait(async () => (await call(`wa_notifications?filament_id=eq.${fil.id}&select=status`))[0]?.status === 'falhou', 'lembrete processado')
const n2 = (await call(`wa_notifications?filament_id=eq.${fil.id}&select=to_wa,body`))[0]
ok(n2.to_wa === '5531977770000' && n2.body.includes('E2E PLA Verde (250 g)'), 'lembrete para o número do Brenner com a cor e os gramas')
await page.goto(BASE + '/gestor/atendimento/configurar')
await page.getByText('Últimos avisos').waitFor()
await shot('avisos-03-lista')
ok(errors.length === 0, 'sem erros na página ' + errors.join(' | '))
await browser.close()
console.log('TODOS os testes E2E de avisos passaram')
