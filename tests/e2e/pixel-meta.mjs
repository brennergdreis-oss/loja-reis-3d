// E2E do pixel da Meta. Supabase e Meta são simulados: só precisa do site ligado:
// VITE_SUPABASE_URL=http://localhost:54321 VITE_SUPABASE_ANON_KEY=teste npx vite
import { chromium } from 'playwright-core'
import fs from 'node:fs'
const BASE = process.env.BASE ?? 'http://localhost:5173'
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const ID = '1234567890123456', TOKEN = '11111111-2222-3333-4444-555555555555', OLD = '99999999-2222-3333-4444-555555555555'
let pixel = ID, paid = false
const product = { id: 'p1', name: 'Caneca', slug: 'caneca', price: 49.9, published: true, available: true, option_values: [], description: null, image_path: null, category_id: null }
const user = { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'admin@teste.local', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 36000
const session = { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, exp, role: 'authenticated' })}.x`, token_type: 'bearer', expires_in: 36000, expires_at: exp, refresh_token: 'r', user }
const rows = {
  store_settings: () => [{ id: 1, store_name: 'Loja', company_name: 'Reis', whatsapp: '553128800363', instagram: 'x', tagline: null, email: null, meta_pixel_id: pixel }],
  business_settings: () => [{ id: 1, pix_key: 'x', pix_holder: 'x', pix_bank: 'x', pix_city: 'x', filament_price_kg: 1, energy_price_kwh: 1, printer_power_w: 1, printer_price: 1, printer_life_hours: 1, default_margin_pct: 1 }],
  products: () => [product],
  loja_checkout_status: () => ({ enabled: true, mercadopago: true, pix: false, frete: false }),
  loja_checkout: () => ({ ok: true, token: TOKEN, link: 'https://mp.exemplo/' }),
  loja_pedido: b => ({ ok: true, pedido: b.p_token === OLD ? 3 : 12, criado: '2026-12-29T00:00:00Z', status: 'aguardando', entrega_status: 'pendente', entrega: 'Rua X', itens: [], frete: 10, desconto: 0, total: 59.9, pago: 0, saldo: paid ? 0 : 59.9, pagamento: 'mercadopago', link: 'https://mp.exemplo/', mp_status: null, pix: null }),
  loja_pedido_andamento: () => ({ ok: false }), claim_first_admin: () => true, is_admin: () => true,
}
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] })
const errors = []
let imgs = [], scripts = 0
async function open(admin) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2, locale: 'pt-BR' })
  const h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  await ctx.route(u => /:54321/.test(u.host), r => {
    const q = r.request(), t = new URL(q.url()).pathname.split('/').pop()
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 200, headers: h })
    if (q.url().includes('/auth/')) return r.fulfill({ headers: h, json: user })
    if (t === 'store_settings' && q.method() === 'PATCH') { pixel = q.postDataJSON().meta_pixel_id; return r.fulfill({ status: 204, headers: h }) }
    const v = rows[t]?.(q.postDataJSON?.() ?? {}) ?? []
    const one = (q.headers().accept ?? '').includes('vnd.pgrst.object')
    if (one && !v[0]) return r.fulfill({ status: 406, headers: h, json: { code: 'PGRST116', message: '0 rows' } })
    return r.fulfill({ headers: h, json: one ? v[0] : v })
  })
  await ctx.route('**/viacep.com.br/**', r => r.fulfill({ headers: h, json: { erro: true } }))
  // script da Meta simulado: registra cada chamada com o endereço da página naquele momento
  await ctx.route('**/connect.facebook.net/**', r => { scripts++; return r.fulfill({ contentType: 'text/javascript', body:
    'window.__calls=[];const f=window.fbq;f.callMethod=(...a)=>window.__calls.push({a,url:location.href});f.queue.splice(0).forEach(a=>f.callMethod(...a));document.cookie="_fbp=fb.1.1.teste;path=/"' }) })
  await ctx.route('**/www.facebook.com/tr/**', r => { imgs.push({ url: r.request().url(), ref: r.request().headers().referer ?? '' }); return r.fulfill({ contentType: 'image/gif', body: '' }) })
  if (admin) await ctx.addInitScript(s => localStorage.setItem('sb-localhost-auth-token', JSON.stringify(s)), session)
  const page = await ctx.newPage(); page.setDefaultTimeout(10000); page.on('pageerror', e => errors.push(e.message))
  return page
}
const calls = p => p.evaluate(() => (window.__calls ?? []).map(c => ({ e: c.a[0] === 'track' ? c.a[1] : c.a[0], d: c.a[2], url: c.url })))
const has = (p, e) => p.waitForFunction(e => (window.__calls ?? []).some(c => c.a[1] === e), e)
try {
  let page = await open()
  await page.goto(BASE + '/produto/caneca')
  await has(page, 'ViewContent'); await has(page, 'PageView')
  let c = await calls(page)
  ok(c.filter(x => x.e === 'PageView').length === 1, 'uma visita por página')
  const v = c.find(x => x.e === 'ViewContent').d
  ok(v.content_ids[0] === 'p1' && v.value === 49.9 && v.currency === 'BRL', 'produto visto com o id do catálogo e o valor')
  await page.getByLabel('Aumentar').click()
  await page.getByRole('button', { name: 'Comprar agora' }).click()
  await has(page, 'AddToCart')
  ok((await calls(page)).find(x => x.e === 'AddToCart').d.value === 99.8, 'carrinho com quantidade 2')
  await page.getByRole('link', { name: /Finalizar compra/ }).click()
  await has(page, 'InitiateCheckout')
  await page.getByLabel('Nome completo').fill('Cliente Teste'); await page.getByLabel('WhatsApp com DDD').fill('31999990000')
  await page.getByLabel('CEP').fill('30140000'); await page.getByLabel('Rua / avenida').fill('Rua X'); await page.getByLabel('Número').fill('1')
  await page.getByLabel('Bairro').fill('Centro'); await page.getByLabel('Cidade').fill('BH'); await page.getByLabel('Estado (UF)').fill('MG')
  await page.getByRole('button', { name: /Fazer pedido/ }).click()
  await page.getByText('Falta pagar').waitFor()
  ok(imgs.length === 0, 'pedido sem pagamento não conta como compra')
  paid = true
  await page.getByText('Pagamento confirmado').waitFor({ timeout: 15000 })
  await page.waitForTimeout(500)
  ok(imgs.length === 1, 'pagamento confirmado envia uma compra')
  const q = new URL(imgs[0].url).searchParams
  ok(q.get('ev') === 'Purchase' && q.get('id') === ID && q.get('cd[value]') === '59.9' && q.get('cd[content_ids]') === '["p1"]' && q.get('eid') === 'pedido-12' && q.get('fbp') === 'fb.1.1.teste', 'compra com valor, produto e pedido')
  c = await calls(page)
  ok(!imgs[0].url.includes(TOKEN) && !imgs[0].ref.includes(TOKEN) && !c.some(x => /pedido|gestor/.test(x.url)), 'o endereço secreto do pedido não vai para a Meta')
  ok(!/Cliente|99999|Rua/.test(JSON.stringify(c) + imgs[0].url), 'nome, telefone e endereço não vão para a Meta')
  scripts = 0
  await page.reload(); await page.getByText('Pagamento confirmado').waitFor(); await page.waitForTimeout(500)
  ok(imgs.length === 1, 'reabrir o pedido não conta de novo')
  await page.goto(`${BASE}/pedido/${OLD}`); await page.getByText('Pagamento confirmado').waitFor(); await page.waitForTimeout(500)
  ok(imgs.length === 1 && scripts === 0, 'pedido de outro canal não conta e a página não carrega o script')

  pixel = null
  page = await open()
  await page.goto(BASE + '/produto/caneca'); await page.getByRole('heading', { name: 'Caneca' }).waitFor(); await page.waitForTimeout(500)
  ok(scripts === 0, 'sem ID, nada da Meta é carregado')

  page = await open(true)
  await page.goto(BASE + '/gestor/configuracoes')
  const field = page.getByLabel(/ID do pixel/)
  await field.fill('abc'); await page.getByRole('button', { name: 'Salvar pixel' }).click()
  await page.getByText('Não achei o ID do pixel').waitFor(); ok(pixel === null, 'recusa ID errado')
  await field.fill(`<script>fbq('init', '${ID}');fbq('track','PageView');</script>`)
  await page.getByRole('button', { name: 'Salvar pixel' }).click()
  await page.getByText('Pixel salvo').waitFor(); ok(pixel === ID && await field.inputValue() === ID, 'aceita o código inteiro e guarda só o ID')
  await page.locator('#pixel').screenshot({ path: `${shots}/pixel-gestor.png` })
  ok(scripts === 0, 'Gestor não carrega o pixel')
  ok(errors.length === 0, 'sem erros na página ' + errors.join())
} finally { await browser.close() }
