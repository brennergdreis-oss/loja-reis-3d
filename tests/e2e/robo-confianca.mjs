// Robô: foto real, resposta única e abordagem de venda. Banco, Meta e IA simulados: nada sai da máquina.
import { execFileSync } from 'node:child_process'
const ok = (c, m) => { if (!c) throw new Error('FALHOU: ' + m); console.log('ok -', m) }
const bundle = '/tmp/bot-confianca.mjs'
execFileSync('npx', ['esbuild', 'functions/_lib/bot.ts', '--bundle', '--format=esm', '--platform=node', `--outfile=${bundle}`, '--log-level=error'])
const { runBotJob, buildSystem } = await import(bundle)

let sent, prompts, replies, ctx, newer, answer, photos
globalThis.fetch = async (url, init) => {
  const u = String(url?.url ?? url)
  const body = init?.body ? JSON.parse(init.body) : null
  if (u.includes('graph.facebook.com')) { sent.push(body); return Response.json({ messages: [{ id: 'wamid.' + sent.length }] }) }
  if (u.includes('anthropic.com')) {
    prompts.push(body.system.map(x => x.text).join('\n'))
    return Response.json({ id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: JSON.stringify({ resposta: 'Qual nome vai na caneca?', transferir_para_humano: false, motivo: '', enviar_catalogo: false, mostrar_produtos: '', mostrar_opcoes: '', foto_da_escolha: { produto: '', opcao: '' }, ...answer }) }] })
  }
  if (u.includes('/rpc/wa_bot_context')) return Response.json(prompts.length && newer ? { skip: true } : ctx)
  if (u.includes('/rpc/loja_checkout_status')) return Response.json({ mercadopago: true })
  if (u.includes('/rpc/wa_bot_reply')) { replies.push(body); return Response.json({}) }
  if (u.includes('/rpc/')) return Response.json(null)
  if (u.includes('/products?')) return Response.json([{ name: 'Caneca', slug: 'caneca', price: 110.9, available: true, image_path: 'c.jpg', category: { name: 'Canecas', sort_order: 1 },
    option_label: 'Clube', option_values: ['Cruzeiro', 'Flamengo'], option_images: { Cruzeiro: 'cru.jpg', Flamengo: 'fla.jpg' }, real_photos: photos }])
  throw new Error('chamada inesperada: ' + u)
}
const REAL = [{ path: 'real-cru.jpg', option: 'Cruzeiro' }, { path: 'real-geral.jpg', option: null }]
const run = async (opts) => {
  sent = []; prompts = []; replies = []; newer = opts.newer ?? false; photos = opts.photos ?? REAL
  answer = opts.escolha ? { foto_da_escolha: { produto: 'Caneca', opcao: opts.escolha } } : {}
  ctx = { skip: false, access_token: 't', phone_number_id: '1', anthropic_api_key: 'k', ai_model: 'x', bot_instructions: null, handoff_message: 'x', wa_id: '5531', profile_name: 'Ana', store: null, pix: null,
    catalog: [{ nome: 'Caneca', preco: 110.9, disponivel: true, categoria: 'Canecas', link: '', descricao: '', observacao: 'Nome' }],
    history: [{ author: 'cliente', body: 'oi', at: '' }, { author: 'robo', body: opts.antes ?? 'Qual é o seu time?', at: '' }, { author: 'cliente', body: 'time', at: '' }] }
  await runBotJob({ SUPABASE_URL: 'http://db', SUPABASE_KEY: 'k' }, 'job', 0)
  return sent.map(m => m.image?.link.split('/').pop() ?? m.type)
}
ok((await run({ escolha: 'Cruzeiro' })).join() === 'cru.jpg,real-cru.jpg,text', 'modelo, foto real do mesmo clube e só depois a pergunta')
ok(/Foto real/.test(sent[1].image.caption) && /@reis\.impressao3d/.test(sent[1].image.caption), 'legenda diz que é foto real e mostra o Instagram')
ok(replies[0].p_text.includes('[Foto real enviada: Caneca - Cruzeiro]'), 'envio fica anotado na conversa')
ok((await run({ escolha: 'Flamengo' })).join() === 'fla.jpg,real-geral.jpg,text', 'sem foto do clube vai a que serve para todas')
ok((await run({ escolha: 'Flamengo', photos: [REAL[0]] })).join() === 'fla.jpg,text', 'nunca manda a caneca do clube rival')
ok((await run({ escolha: 'Cruzeiro', antes: '[Foto real enviada: Caneca - Cruzeiro]\nok' })).join() === 'cru.jpg,text', 'só uma foto real por conversa')
ok((await run({ escolha: 'Cruzeiro', photos: [] })).join() === 'cru.jpg,text', 'produto sem foto real segue como antes')
ok((await run({ escolha: 'Cruzeiro', newer: true })).length === 0 && !replies.length, 'cliente escreveu de novo durante a resposta: não responde em dobro')
await run({})
ok(/UMA pergunta por mensagem/.test(prompts[0]) && /devolve o valor/.test(prompts[0]) && !/\n- Pronta entrega/.test(prompts[0]), 'instruções de venda e produto personalizado sem "pronta entrega"')
ok(!/cartão em até 12x/.test(buildSystem({ store: null, pix: null, catalog: [], bot_instructions: null, mercadopago: false })), 'sem Mercado Pago não oferece cartão')
console.log('TODOS_OS_TESTES_PASSARAM')
