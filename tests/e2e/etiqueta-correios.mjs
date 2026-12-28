// E2E da etiqueta dos Correios. O Supabase é simulado aqui mesmo: só precisa do site ligado:
// VITE_SUPABASE_URL=http://localhost:54321 VITE_SUPABASE_ANON_KEY=teste npx vite
import { chromium } from 'playwright-core'
import fs from 'node:fs'
const BASE = process.env.BASE ?? 'http://localhost:5173'
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const user = { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'admin@teste.local', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 36000
const session = { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, exp, role: 'authenticated' })}.x`, token_type: 'bearer', expires_in: 36000, expires_at: exp, refresh_token: 'r', user }
const order = { id: 'o1', number: 42, customer_id: 'c1', status: 'concluido', delivery_method: 'correios_sedex', delivery_status: 'pendente',
  delivery_info: 'Correios PAC, 8 dias úteis, R$ 21,90 · Cliente de Teste · WhatsApp 5531999990000 · Rua das Flores, 10 - Apto 201, Centro, Ipatinga/MG · CEP 35160-000',
  discount: 0, shipping: 21.9, created_at: '2026-12-28T12:00:00Z', updated_at: '2026-12-28T12:00:00Z', customer_name: 'Cliente de Teste', items_total: 110.9, total: 132.8, paid: 132.8, balance: 0 }
let sender = null
const tables = {
  orders_v: () => [order], customers: () => [{ id: 'c1', name: 'Cliente de Teste', whatsapp: '5531999990000', address: 'Rua Antiga, 1, Centro, Betim/MG · CEP 32600-000' }],
  order_items: () => [{ id: 'i1', name: 'Caneca personalizada de clubes', description: 'Clube: Cruzeiro · Nome: Eduardo', quantity: 2, unit_price: 55.45, position: 0 }],
  shipping_settings: () => [{ id: 1, origin_cep: '30140000', sender }],
}
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] })
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2, locale: 'pt-BR' })
const errors = []
await ctx.route(u => /supabase|:54321/.test(u.host), r => {
  const q = r.request(), u = new URL(q.url()), t = u.pathname.split('/').pop()
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  if (q.method() === 'OPTIONS') return r.fulfill({ status: 200, headers })
  if (u.pathname.includes('/auth/')) return r.fulfill({ headers, json: user })
  if (t === 'claim_first_admin' || t === 'is_admin') return r.fulfill({ headers, json: true })
  if (t === 'shipping_settings' && q.method() === 'PATCH') { sender = q.postDataJSON().sender; return r.fulfill({ status: 204, headers }) }
  const rows = tables[t]?.() ?? []
  const one = (q.headers().accept ?? '').includes('vnd.pgrst.object')
  if (one && !rows[0]) return r.fulfill({ status: 406, headers, json: { code: 'PGRST116', message: '0 rows' } })
  return r.fulfill({ headers, json: one ? rows[0] : rows })
})
await ctx.route('**/viacep.com.br/**', r => r.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { logradouro: 'Rua Exemplo', bairro: 'Savassi', localidade: 'Belo Horizonte', uf: 'MG' } }))
await ctx.addInitScript(([s, k]) => { if (k) localStorage.setItem(k, JSON.stringify(s)); if (window !== top) window.print = () => { top.__printed = (top.__printed ?? 0) + 1 } }, [session, process.env.AUTH_KEY ?? 'sb-localhost-auth-token'])
const page = await ctx.newPage(); page.setDefaultTimeout(10000)
page.on('pageerror', e => errors.push(e.message))
try {
  await page.goto(BASE + '/gestor/pedidos/o1')
  await page.getByRole('button', { name: /Envio pelos Correios/ }).click()
  const dlg = page.getByRole('dialog'), label = page.frameLocator('iframe[title="Prévia da etiqueta"]')
  const print = dlg.getByRole('button', { name: 'Imprimir etiqueta' })
  const txt = await label.locator('.to').innerText()
  ok(/Rua das Flores, 10[\s\S]*Apto 201 - Centro[\s\S]*35160-000[\s\S]*Ipatinga \/ MG/.test(txt), 'destinatário vem do endereço da compra, não do cadastro antigo')
  ok(/2x Caneca.*Cruzeiro/.test(await label.locator('.prod').innerText()), 'mostra o produto')
  await page.waitForFunction(() => [...document.querySelectorAll('.ship-label input')].some(i => i.value === 'Rua Exemplo, '))
  ok(await print.isDisabled(), 'sem número do remetente não imprime')
  const rua = dlg.getByLabel('Rua e número').nth(1); await rua.fill('Rua Exemplo, 100')
  await page.screenshot({ path: `${shots}/etiqueta-1.png` })
  await print.click()
  await page.waitForFunction(() => window.__printed === 1)
  await page.getByText('Remetente salvo').waitFor()
  ok(sender.rua === 'Rua Exemplo, 100' && sender.uf === 'MG', 'remetente salvo')
  await dlg.getByRole('button', { name: 'Fechar' }).click()
  await page.getByRole('button', { name: /Envio pelos Correios/ }).click()
  await print.waitFor(); ok(await print.isEnabled() && await dlg.getByLabel('Rua e número').count() === 1, 'na próxima já abre pronto')
  await page.screenshot({ path: `${shots}/etiqueta-2.png` })
  for (const [paper, name] of [['a4', 'Folha A4'], ['termica', 'Etiqueta 10 x 15']]) {
    await dlg.getByLabel(name).check()
    const p2 = await ctx.newPage(); await p2.setContent(await page.locator('.ship-label iframe').getAttribute('srcdoc'))
    const pdf = await p2.pdf({ path: `${shots}/etiqueta-${paper}.pdf`, preferCSSPageSize: true, printBackground: true })
    ok((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length === 1, `${paper}: sai em uma página`); await p2.close()
  }
  for (const [paper, name] of [['a4', 'Folha A4'], ['termica', 'Etiqueta 10 x 15']]) {
    await dlg.getByLabel(name).check()
    const [dl] = await Promise.all([page.waitForEvent('download'), dlg.getByRole('button', { name: 'Salvar em PDF' }).click()])
    const file = `${shots}/salvo-${paper}.pdf`; await dl.saveAs(file)
    ok(dl.suggestedFilename() === 'etiqueta-correios-pedido-42.pdf' && fs.readFileSync(file).subarray(0, 5).toString() === '%PDF-', `${paper}: salva em PDF`)
  }
  await dlg.getByLabel('Mostrar o produto').uncheck(); ok(await label.locator('.prod').count() === 0, 'dá para esconder o produto')
  await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: `${shots}/etiqueta-celular.png` })
  ok(await page.evaluate(() => { const m = document.querySelector('.modal'); const b = m.getBoundingClientRect(); return m.scrollWidth <= m.clientWidth && [...m.querySelectorAll('.modal-actions .btn')].every(x => x.getBoundingClientRect().left >= b.left) }), 'cabe no celular')
  // endereço e lista de produtos compridos: o remetente continua dentro da etiqueta
  await dlg.getByLabel('Mostrar o produto').check()
  await dlg.locator('textarea').fill(Array(12).fill('3x Produto com um nome bem comprido para testar a quebra de linha da etiqueta').join('\n'))
  for (const l of ['Nome', 'Rua e número', 'Complemento e bairro']) await dlg.getByLabel(l).first().fill('Texto bem comprido, 1234 '.repeat(4))
  for (const name of ['Folha A4', 'Etiqueta 10 x 15']) {
    await dlg.getByLabel(name).check(); await page.waitForTimeout(300)
    ok(await label.locator('.et').evaluate(e => e.querySelector('.from').getBoundingClientRect().bottom <= e.getBoundingClientRect().bottom), `${name}: texto comprido cabe`)
    const [dl] = await Promise.all([page.waitForEvent('download'), dlg.getByRole('button', { name: 'Salvar em PDF' }).click()])
    await dl.saveAs(`${shots}/comprido-${name.slice(0, 5)}.pdf`)
  }
  ok(errors.length === 0, 'sem erro na tela ' + errors.join())
} catch (e) { await page.screenshot({ path: `${shots}/FAIL.png` }); console.log(e.message, errors); process.exitCode = 1 }
await browser.close()
