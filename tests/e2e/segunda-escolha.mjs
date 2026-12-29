// E2E das duas escolhas do troféu (cor do kimono, depois cor da faixa). Supabase simulado: só precisa do site ligado:
// VITE_SUPABASE_URL=http://localhost:54321 VITE_SUPABASE_ANON_KEY=teste npx vite
import { chromium } from 'playwright-core'
import fs from 'node:fs'
const BASE = process.env.BASE ?? 'http://localhost:5173'
const shots = '/tmp/e2e-shots'; fs.mkdirSync(shots, { recursive: true })
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const foto = process.env.FOTO && fs.existsSync(process.env.FOTO) ? fs.readFileSync(process.env.FOTO) : null
const base = { published: true, available: false, category_id: null, option_images: {}, option2_label: null, option2_values: [], note_label: null }
const trofeu = { ...base, id: 'p1', name: 'Troféu Kimono de Jiu-Jitsu', slug: 'trofeu', price: 99.9, image_path: foto ? 'trofeu.jpg' : null,
  description: 'Troféu em formato de kimono de jiu-jitsu, impresso em 3D, com faixa amarrada e base.',
  option_label: 'Cor do kimono', option_values: ['Azul', 'Branco', 'Preto'], option2_label: 'Cor da faixa', option2_values: ['Branca', 'Azul', 'Roxa', 'Marrom', 'Preta'], note_label: 'Nome para personalizar o troféu' }
const caneca = { ...base, id: 'p2', name: 'Caneca', slug: 'caneca', price: 110.9, image_path: null, description: null,
  option_label: 'Clube', option_values: ['Cruzeiro', 'Flamengo'], option_images: { Cruzeiro: 'a.jpg' }, note_label: 'Nome para personalizar a caneca' }
let checkout = null
const rows = {
  store_settings: () => [{ id: 1, store_name: 'Loja', company_name: 'Reis', whatsapp: '553128800363', instagram: 'x', tagline: null, email: null, meta_pixel_id: null }],
  products: u => { const s = u.searchParams.get('slug'); return [trofeu, caneca].filter(p => !s || s === `eq.${p.slug}`) },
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
    if (u.pathname.includes('/storage/')) return foto ? r.fulfill({ headers: h, contentType: 'image/jpeg', body: foto }) : r.fulfill({ status: 404, headers: h })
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
  const kimono = page.getByRole('group', { name: /cor do kimono/ }), faixa = page.getByRole('group', { name: /cor da faixa/ })
  const add = page.getByRole('button', { name: 'Adicionar ao carrinho' })
  await page.goto(BASE + '/produto/trofeu'); await kimono.waitFor()
  ok((await kimono.getByRole('button').allTextContents()).join() === 'Azul,Branco,Preto', 'kimono azul, branco e preto em botões')
  ok(await faixa.count() === 0, 'faixa só depois do kimono')
  await add.click()
  ok(await page.getByText('Escolha a cor do kimono para fazer o pedido.').isVisible(), 'sem kimono não entra no carrinho')
  await kimono.getByRole('button', { name: 'Azul' }).click()
  ok((await faixa.getByRole('button').allTextContents()).join() === 'Branca,Azul,Roxa,Marrom,Preta', 'depois do kimono aparecem as cores da faixa')
  ok(await page.getByText('para fazer o pedido').count() === 0, 'faixa não abre já com erro')
  await add.click()
  ok(await page.getByText('Escolha a cor da faixa para fazer o pedido.').isVisible(), 'sem faixa não entra no carrinho')
  await faixa.getByRole('button', { name: 'Roxa' }).click()
  await add.click()
  ok(await page.getByText('Escreva o nome ou marque "Sem nome"').isVisible(), 'pede o nome ou "Sem nome"')
  await page.getByLabel(/Nome para personalizar/).fill('Mestre João')
  await page.screenshot({ path: shots + '/trofeu-cores.png' })
  await add.click(); await page.getByText('Produto adicionado ao carrinho').waitFor()
  await faixa.getByRole('button', { name: 'Preta' }).click()
  await page.getByLabel('Sem nome').check()
  await page.getByRole('button', { name: 'Comprar agora' }).click()
  await page.getByText('Cor da faixa: Preta').waitFor()
  ok(await page.getByText('Cor do kimono: Azul').count() === 2 && await page.getByText('Cor da faixa: Roxa').count() === 1, 'faixas diferentes viram linhas diferentes no carrinho')
  await page.getByRole('link', { name: /Finalizar compra/ }).click()
  await page.getByLabel('Nome completo').fill('Cliente Teste'); await page.getByLabel('WhatsApp com DDD').fill('31999990000')
  await page.getByLabel('CEP').fill('30140000'); await page.getByLabel('Rua / avenida').fill('Rua X'); await page.getByLabel('Número').fill('1')
  await page.getByLabel('Bairro').fill('Centro'); await page.getByLabel('Cidade').fill('BH'); await page.getByLabel('Estado (UF)').fill('MG')
  await page.getByRole('button', { name: /Fazer pedido/ }).click(); await page.getByText('parou no teste').waitFor()
  ok(checkout.itens.map(i => `${i.option}/${i.option2}/${i.note}`).join() === 'Azul/Roxa/Mestre João,Azul/Preta/Sem nome', 'as duas cores e o nome vão no pedido')

  // item de antes da mudança (cor escrita à mão) sai do carrinho com aviso
  await page.evaluate(() => localStorage.setItem('reis3d-carrinho', JSON.stringify([{ key: 'x', product_id: 'p1', slug: 'trofeu', name: 'Troféu', price: 99.9, image_path: null, option_label: null, option: null, note_label: 'Cores', note: 'azul', qty: 1 }])))
  await page.goto(BASE + '/carrinho')
  ok(await page.getByText('As opções mudaram').waitFor().then(() => true), 'carrinho antigo pede para escolher de novo')

  await page.goto(BASE + '/produto/caneca')
  await page.getByLabel(/Escolha o clube/).selectOption('Flamengo')
  ok(await page.getByLabel(/Nome para personalizar/).isVisible(), 'caneca continua com lista, foto e nome')

  const cel = await open({ width: 390, height: 844 })
  await cel.goto(BASE + '/produto/trofeu')
  await cel.getByRole('button', { name: 'Preto' }).click(); await cel.getByRole('button', { name: 'Marrom' }).click()
  await cel.getByRole('group', { name: /cor do kimono/ }).evaluate(e => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - 420))
  await cel.screenshot({ path: shots + '/trofeu-cores-celular.png' })
  ok(await cel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'cabe no celular')
  ok(errors.length === 0, 'sem erros na página ' + errors.join())
} finally { await browser.close() }
