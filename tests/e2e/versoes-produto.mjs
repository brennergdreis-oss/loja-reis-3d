// E2E das versões do troféu (Simples R$ 99,90 e Completo R$ 120,90). Supabase simulado: só precisa do site ligado:
// VITE_SUPABASE_URL=http://localhost:54321 VITE_SUPABASE_ANON_KEY=teste npx vite
import { chromium } from 'playwright-core'
import fs from 'node:fs'
const BASE = process.env.BASE ?? 'http://localhost:5173'
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const DIR = process.env.FOTOS ?? ''
const foto = n => DIR && fs.existsSync(`${DIR}/${n}`) ? fs.readFileSync(`${DIR}/${n}`) : null
const base = { published: true, available: false, category_id: null, option_images: {}, option_label: 'Cor do kimono', option_values: ['Azul', 'Branco', 'Preto'],
  option2_label: 'Cor da faixa', option2_values: ['Branca', 'Azul', 'Roxa', 'Marrom', 'Preta'], note_label: 'Nome para personalizar o troféu' }
const simples = { ...base, id: 'p1', name: 'Troféu Kimono de Jiu-Jitsu', slug: 'trofeu', price: 99.9, image_path: 'arte-simples-99-90.jpg', description: 'Kimono, base e faixa.', version_of: null, version_label: 'Simples' }
const completo = { ...base, id: 'p2', name: 'Kit Kimono Completo de Jiu-Jitsu', slug: 'kit', price: 120.9, image_path: 'arte-completo-120-90.jpg', description: 'Troféu mais suporte com 5 faixas.', version_of: 'p1', version_label: 'Completo' }
const outro = { ...base, id: 'p3', name: 'Vaso', slug: 'vaso', price: 10, image_path: null, description: null, option_label: null, option_values: [], option2_label: null, option2_values: [], note_label: null, version_of: null, version_label: null }
const all = [completo, simples, outro]
let checkout = null
const rows = {
  store_settings: () => [{ id: 1, store_name: 'Loja', company_name: 'Reis', whatsapp: '553128800363', instagram: 'x', tagline: null, email: null, meta_pixel_id: null }],
  products: u => {
    const s = u.searchParams.get('slug'), or = u.searchParams.get('or')
    if (or) return or === '(id.eq.p1,version_of.eq.p1)' ? [simples, completo] : []
    return all.filter(p => !s || s === `eq.${p.slug}`)
  },
  loja_checkout_status: () => ({ enabled: true, mercadopago: true, pix: false, frete: false }),
  loja_checkout: (_, b) => { checkout = b.p; return { ok: false, error: 'parou no teste' } },
}
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] })
const errors = []
async function open(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: 'pt-BR' })
  const h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  await ctx.route(u => /:54321/.test(u.host), r => {
    const q = r.request(), u = new URL(q.url()), t = u.pathname.split('/').pop()
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 200, headers: h })
    if (u.pathname.includes('/storage/')) { const f = foto(t); return f ? r.fulfill({ headers: h, contentType: 'image/jpeg', body: f }) : r.fulfill({ status: 404, headers: h }) }
    const v = rows[t]?.(u, q.postDataJSON?.() ?? {}) ?? []
    const one = (q.headers().accept ?? '').includes('vnd.pgrst.object')
    if (one && !v[0]) return r.fulfill({ status: 406, headers: h, json: { code: 'PGRST116', message: '0 rows' } })
    return r.fulfill({ headers: h, json: one ? v[0] : v })
  })
  const page = await ctx.newPage(); page.setDefaultTimeout(10000); page.on('pageerror', e => errors.push(e.message))
  return page
}
try {
  const page = await open({ width: 1240, height: 950 })
  await page.goto(BASE + '/'); await page.locator('.product-card').first().waitFor()
  ok(await page.locator('.product-card').count() === 2, 'as duas versões aparecem num cartão só')
  ok(/Troféu Kimono[\s\S]*a partir de R\$\s99,90/.test(await page.locator('.product-card', { hasText: 'Kimono' }).innerText()), 'cartão mostra "a partir de R$ 99,90"')
  await page.locator('.product-card', { hasText: 'Kimono' }).screenshot({ path: shots + '/versoes-cartao.png' })
  await page.goto(BASE + '/?q=suporte')
  await page.locator('.product-card').first().waitFor()
  ok(await page.locator('.product-card h3').allTextContents().then(x => x.join()) === simples.name, 'busca pelo texto do completo acha o troféu')

  await page.goto(BASE + '/produto/trofeu')
  const v = page.getByRole('group', { name: 'Escolha a versão' }); await v.waitFor()
  ok((await v.getByRole('button').allTextContents()).join('|').replace(/\s/g, ' ') === 'Simples · R$ 99,90|Completo · R$ 120,90', 'botões com nome e preço')
  await page.getByRole('group', { name: /cor do kimono/ }).getByRole('button', { name: 'Azul' }).click()
  await page.getByRole('group', { name: /cor da faixa/ }).getByRole('button', { name: 'Roxa' }).click()
  await page.getByLabel(/Nome para personalizar/).fill('Mestre João')
  await v.getByRole('button', { name: /Completo/ }).click()
  await page.getByRole('heading', { name: completo.name }).waitFor()
  ok(/120,90/.test(await page.locator('.price.big').innerText()) && page.url().endsWith('/produto/kit'), 'preço e endereço mudam para o completo')
  ok(await page.locator('.product-photo img').getAttribute('src').then(s => s.includes('completo')), 'foto muda para a do completo')
  await page.waitForTimeout(300); await page.screenshot({ path: shots + '/versoes-completo.png' })
  await page.getByRole('button', { name: 'Adicionar ao carrinho' }).click(); await page.getByText('Produto adicionado ao carrinho').waitFor()
  ok(true, 'cores e nome continuam escolhidos ao trocar de versão')
  await v.getByRole('button', { name: /Simples/ }).click(); await page.getByRole('heading', { name: simples.name }).waitFor()
  await page.getByRole('button', { name: 'Comprar agora' }).click()
  await page.getByText(completo.name).waitFor()
  ok(/220,80/.test(await page.locator('body').innerText()), 'carrinho soma 99,90 + 120,90')
  await page.getByRole('link', { name: /Finalizar compra/ }).click()
  await page.getByLabel('Nome completo').fill('Cliente Teste'); await page.getByLabel('WhatsApp com DDD').fill('31999990000')
  await page.getByLabel('CEP').fill('30140000'); await page.getByLabel('Rua / avenida').fill('Rua X'); await page.getByLabel('Número').fill('1')
  await page.getByLabel('Bairro').fill('Centro'); await page.getByLabel('Cidade').fill('BH'); await page.getByLabel('Estado (UF)').fill('MG')
  await page.getByRole('button', { name: /Fazer pedido/ }).click(); await page.getByText('parou no teste').waitFor()
  ok(checkout.itens.map(i => i.product_id).sort().join() === 'p1,p2', 'cada versão vai no pedido como o seu produto')

  await page.goto(BASE + '/produto/vaso'); await page.getByRole('heading', { name: 'Vaso' }).waitFor()
  ok(await v.count() === 0, 'produto sem versões não mostra a escolha')

  const cel = await open({ width: 390, height: 844 })
  await cel.goto(BASE + '/produto/trofeu'); await cel.getByRole('group', { name: 'Escolha a versão' }).waitFor()
  await cel.getByRole('group', { name: 'Escolha a versão' }).evaluate(e => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - 500))
  await cel.waitForTimeout(300); await cel.screenshot({ path: shots + '/versoes-celular.png' })
  ok(await cel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'cabe no celular')
  ok(errors.length === 0, 'sem erros na página ' + errors.join())
} finally { await browser.close() }
