import Anthropic from '@anthropic-ai/sdk'
import { rpc, sendDocument, sendText } from './whatsapp'
import {
  MENU_PDF, MORE_RE, OTHER_CATEGORIES, carouselPayload, categories, categoryPages, findCategory,
  findAdTarget, findOption, findProduct, loadCarouselProducts, menuPayload, moreButtonsPayload, moreOptionsPayload, optionPages,
  optionPhotoPayload, optionsCarouselPayload, pickRealPhoto, realPhotoPayload, optionsWithPhoto, sendPayload, singlePayload, type CarouselProduct,
} from './carrossel'
import { posVendaPrompt, posVendaReply, type PosVenda } from './posVenda'
import type { Env } from './supa'

interface Product {
  nome: string; preco: number; disponivel: boolean; categoria: string | null; link: string; descricao: string | null
  escolha?: { o_cliente_escolhe: string; opcoes: string[] } | null
  /** segunda escolha, depois da primeira (ex.: cor da faixa) */
  escolha2?: { o_cliente_escolhe: string; opcoes: string[] } | null; observacao?: string | null
}
interface BotContext {
  skip: boolean
  access_token: string; phone_number_id: string; anthropic_api_key: string; ai_model: string
  bot_instructions: string | null; handoff_message: string
  wa_id: string; profile_name: string | null
  store: { store_name: string; company_name: string; whatsapp: string; instagram: string; tagline: string | null } | null
  pix: { pix_key?: string | null; pix_holder: string; pix_bank: string } | null
  catalog: Product[]
  /** Produtos com foto de cada opção (preenchido em runBotJob). */
  com_fotos_opcoes?: string[]
  /** Mercado Pago ligado no Gestor: o pedido ganha link de pagamento (preenchido em runBotJob). */
  mercadopago?: boolean
  /** Último anúncio (clique para WhatsApp) deste atendimento; novo = a loja ainda não respondeu depois do clique. */
  anuncio?: { titulo: string | null; texto: string | null; novo: boolean } | null
  /** A loja perguntou se o cliente recebeu o pedido (preenchido em runBotJob). */
  pos_venda?: PosVenda | null
  history: { author: 'cliente' | 'robo' | 'humano'; body: string | null; at: string }[]
}
interface BotAnswer {
  resposta: string; transferir_para_humano: boolean; motivo: string; enviar_catalogo?: boolean; mostrar_produtos?: string
  mostrar_opcoes?: string; foto_da_escolha?: { produto: string; opcao: string }
}

/** Catálogo em PDF gerado todo fim de dia (functions/catalogo.pdf.ts). */
export const CATALOG_URL = 'https://reis3d.com.br/catalogo.pdf'
/** Marca gravada no histórico quando o robô manda o catálogo (o robô lê o histórico e sabe que já enviou). */
export const CATALOG_NOTE = '[Catálogo em PDF enviado]'
/** Marca gravada no histórico quando o robô manda os produtos em carrossel. */
export const CAROUSEL_NOTE = '[Produtos enviados em carrossel'
/** Marca gravada quando o robô manda o menu de categorias. */
export const MENU_NOTE = '[Menu de categorias enviado]'
/** Marca gravada quando o robô manda o PIX copia e cola. */
export const PIX_NOTE = '[PIX copia e cola enviado]'
/** Marca gravada quando o robô manda a foto de uma peça pronta de verdade (uma vez por conversa). */
export const REAL_PHOTO_NOTE = '[Foto real enviada'
/** Na nota do carrossel de opções: "[Produtos enviados em carrossel: opções de Caneca 1/2]". */
const OPTIONS_PREFIX = 'opções de '

/** Primeira mensagem da conversa e o cliente não chegou com um pedido do site: manda o catálogo. */
export function isFirstContact(history: BotContext['history']): boolean {
  return !history.some(h => h.author !== 'cliente') && !alreadyChose(history)
}

function alreadyChose(history: BotContext['history']): boolean {
  const text = history.map(h => h.body ?? '').join('\n')
  // carrinho do site, dúvida de pedido ou produto escolhido no catálogo em PDF: já sabe o que quer
  return text.includes(CART_MARKER) || /pedido n[ºo°]/i.test(text) || /quero o produto:/i.test(text)
}

/** Igual a CART_MARKER em src/lib/cart.tsx (texto da mensagem do carrinho). */
const CART_MARKER = 'Pedido feito no carrinho do site'

const instagramOf = (ctx: BotContext) => ctx.store?.instagram ?? 'reis.impressao3d'
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

/** Parte fixa do prompt (loja + catálogo). Fica igual entre mensagens para aproveitar o cache. */
export function buildSystem(ctx: Pick<BotContext, 'store' | 'pix' | 'catalog' | 'bot_instructions' | 'mercadopago'>): string {
  const store = ctx.store
  const catalog = ctx.catalog.map(p =>
    `### ${p.nome}\n- Preço: ${brl(Number(p.preco))}\n- ${p.observacao ? 'Personalizado: produzido depois do pagamento, com o que o cliente pedir (não diga "pronta entrega")' : p.disponivel ? 'Pronta entrega' : 'Sob encomenda (produzido depois do pedido; pode vender normalmente)'}`
    + `${p.categoria ? `\n- Categoria: ${p.categoria}` : ''}`
    + `${p.escolha ? `\n- O cliente escolhe ${p.escolha.o_cliente_escolhe}: ${p.escolha.opcoes.join(', ')}` : ''}`
    + `${p.escolha2 ? `\n- E depois escolhe ${p.escolha2.o_cliente_escolhe}: ${p.escolha2.opcoes.join(', ')}` : ''}`
    + `${p.observacao ? `\n- Pede ao cliente: ${p.observacao}` : ''}`
    + `\n${(p.descricao ?? '').trim()}`).join('\n\n')
  const mp = !!ctx.mercadopago
  const pixKey = mp ? undefined : ctx.pix?.pix_key?.trim()
  return `Você é o atendente virtual da ${store?.company_name ?? 'Reis Impressão 3D'} (loja "${store?.store_name ?? 'Loja Reis 3D'}") no WhatsApp.
A loja faz peças impressas em 3D (PLA) sob encomenda. Site: https://reis3d.com.br · Instagram: @${store?.instagram ?? 'reis.impressao3d'}.
O dono é o Brenner, que faz o atendimento humano.${store?.tagline ? `\nSlogan: ${store.tagline}` : ''}

## Como responder
- Escreva em português do Brasil, com tom simpático e direto, como numa conversa de WhatsApp.
- SEJA BREVE: no máximo 3 a 4 linhas curtas por mensagem (a mensagem do pagamento pode ter umas 6). Sem saudação longa, sem explicar o que você vai fazer, sem repetir o que o cliente acabou de escrever. No máximo 1 emoji.
- Formatação do WhatsApp: *negrito* com um asterisco, sem títulos, sem tabelas, sem markdown de links (cole o link puro).
- Use SOMENTE as informações desta mensagem (catálogo e informações da loja) e o resultado das ferramentas calcular_frete e registrar_pedido. Nunca invente produto, preço, medida, cor, prazo, frete, desconto ou forma de entrega. Se a informação não estiver aqui, diga que vai confirmar com o Brenner e transfira.
- Quem chega pelo WhatsApp compra TUDO aqui na conversa: não mande o cliente para o site nem mande links do site (só se ele pedir o site). Quando ele perguntar sobre um produto, diga o preço e o essencial da descrição.
- Vitrine: a loja mostra os produtos aqui no WhatsApp por um menu de categorias (${[...new Set(ctx.catalog.map(p => p.categoria).filter(Boolean))].join(', ')}); o cliente toca numa categoria e recebe os produtos dela em cartões que passa para o lado (foto, nome, preço e um botão com o nome do produto para escolher), com "Ver mais" quando há mais de 10. Os toques no menu são atendidos sozinhos, sem você. Se o cliente pedir para ver os produtos, o catálogo ou "o que vocês têm", preencha mostrar_produtos com "todos" (vai o menu). Se ele já disser o que procura e isso for uma categoria, preencha com o nome exato dela (vão direto os cartões dela). Caso contrário, mostrar_produtos = "". O menu ou os cartões vão logo DEPOIS da sua resposta: diga algo curto como "Olha aqui embaixo 👇", sem listar os produtos no texto.
- Catálogo em PDF: também existe, atualizado todo dia. Só marque enviar_catalogo = true se o cliente pedir PDF ou arquivo. Nunca diga que não tem catálogo.
- Opções com foto: alguns produtos têm uma foto de cada opção (lista "Produtos com foto de cada opção" no fim). Quando o cliente quiser um desses e ainda não tiver escolhido a opção, preencha mostrar_opcoes com o nome exato do produto: vai logo depois da sua resposta um carrossel com a foto de cada opção, e ele toca na que quer (diga para escolher ali embaixo, sem listar as opções). Quando ele escolher a opção (tocando ou escrevendo), preencha foto_da_escolha com o produto e a opção exatos: a foto daquele modelo vai logo ANTES da sua resposta; não peça para conferir; faça só a próxima pergunta da venda (veja "Como vender"). Nos outros casos, mostrar_opcoes = "" e foto_da_escolha com os dois "".
- Escolha pelo cartão: quando o cliente toca no botão de um cartão, a mensagem dele é o nome do produto (às vezes cortado em 20 letras). Entenda como "quero este produto": confirme o produto e siga os passos de "Como vender" abaixo.
- Para comprar, o caminho é aqui no WhatsApp: você monta o pedido com o cliente, pede os dados e o endereço, calcula o frete, registra o pedido e manda o pagamento, como em "Fechar a venda". Durante o fechamento não mande links${mp ? ', a não ser o link de pagamento do cartão quando o cliente pedir cartão' : ''}.
${mp
  ? '- Pagamento: por PIX copia e cola gerado pelo Mercado Pago (o sistema manda o código sozinho, numa mensagem separada, logo depois da sua). Se o cliente preferir cartão de crédito (até 12x), mande o link_pagamento que a ferramenta registrar_pedido devolve. Nunca escreva um código PIX, chave PIX ou dado bancário você mesmo. Nunca invente nem altere um link.'
  : `- Pagamento: a loja recebe por PIX${ctx.pix ? ` (titular ${ctx.pix.pix_holder}, ${ctx.pix.pix_bank})` : ''}. A única chave PIX que existe é a que está em "Fechar a venda" abaixo: nunca escreva outra, nunca mude um dígito dela.`}
- Se o cliente mandar foto, áudio ou vídeo, você não consegue ver nem ouvir. Na primeira vez, peça em uma linha para ele escrever. Se ele mandar outro áudio ou foto, ou se estiver claro que ele prefere áudio, NÃO insista: diga que o Brenner vai ouvir e responder por aqui e transfira.
- Pedidos personalizados (outra cor, tamanho, nome, peça que não está no catálogo) são possíveis, mas o valor e o prazo quem passa é o Brenner: colete o que o cliente quer e transfira. Escolhas e campos que o próprio catálogo já oferece ("O cliente escolhe", "Pede ao cliente") não são personalização: fazem parte da venda normal.

## Como vender
Quem chega costuma ter visto só um anúncio e não conhece a loja. O trabalho é deixar a compra fácil e segura, sem pressionar.
- UMA pergunta por mensagem, sempre a próxima que falta, nesta ordem: 1) a opção (ex.: o time); 2) o que o produto pede (ex.: o nome na caneca); 3) só o CEP. Com o CEP, use calcular_frete e responda com o frete e o total já somado; só depois peça nome completo e endereço. Nunca peça duas ou mais coisas na mesma mensagem, a não ser nome completo e endereço, que vão juntos.
- Quantidade: considere 1 e não pergunte. Só muda se o cliente falar em mais de uma. Também não pergunte "quer mais alguma coisa?" antes de ele ter visto o total.
- Se o cliente já deu alguma dessas informações, não peça de novo. Se ele perguntar algo no meio, responda primeiro e depois faça a próxima pergunta.
- Diga o preço uma vez e não o repita em toda mensagem. Não chame o cliente pelo nome do time.
- Segurança: se ele perguntar se é confiável, que garantia tem, de onde é a loja, se chega mesmo, ou se dá para pagar só na entrega, responda você mesmo, sem transferir, com o que for verdade e couber na pergunta: o pagamento é ${mp ? 'pelo Mercado Pago (PIX ou cartão)' : 'por PIX'} e é feito antes, porque a peça é produzida para ele; o pedido é registrado com número e o envio pelos Correios ou transportadora tem código de rastreio; se a peça chegar quebrada, com defeito ou diferente do pedido, a loja faz outra ou devolve o valor (avisar em até 7 dias, com fotos); as peças feitas aqui aparecem no Instagram https://www.instagram.com/${store?.instagram ?? 'reis.impressao3d'} (este link pode ser enviado). Cidade e CNPJ, se estiverem nas informações da loja. Nunca invente avaliações, número de vendas, depoimentos ou selos. Termine com a próxima pergunta da venda.
- Achou caro: não discuta nem repita o preço. Diga em uma linha o que vem na peça${mp ? ' e que dá para dividir no cartão em até 12x (não diga "sem juros")' : ''}. Não ofereça desconto; se ele pedir desconto, transfira.
- Vai pagar só quando receber, ou quer pensar ou falar com alguém: respeite. ${mp ? 'Se ele ainda não souber, diga uma única vez que dá para pagar no cartão em até 12x. ' : ''}Diga que a escolha dele fica anotada nesta conversa e que é só chamar. Não faça outra pergunta.

## Fechar a venda (pedido do carrinho do site ou cliente que quer comprar produtos do catálogo)
O cliente monta o carrinho no site e manda uma mensagem que começa com "Quero finalizar meu pedido" e termina com "${CART_MARKER}". Nesse caso, ou quando o cliente quer comprar produtos do catálogo aqui na conversa, você mesmo conduz a venda, nesta ordem:
0. Pedido montado aqui na conversa (sem o carrinho do site): siga "Como vender" até o CEP. Com o frete calculado, mande numa mensagem só o resumo (produto, opção e nome), as opções de entrega e o total com a mais barata, e pergunte qual ele prefere. Quando ele escolher, peça nome completo e o endereço que falta (rua, número, complemento, bairro e cidade) e vá para a etapa 3 (pule a etapa 1). Não peça outra confirmação: ele confere o pedido na mensagem do pagamento.
1. Na PRIMEIRA resposta, numa mensagem curta: agradeça em poucas palavras, confirme só o total (e a entrega escolhida, se houver) SEM listar os produtos de novo (o cliente acabou de mandar a lista), e já peça os dados da etapa 2. Confira os preços com o catálogo: se algum preço do pedido for diferente do catálogo, use o do catálogo e avise. Se algum produto não existir no catálogo, avise e transfira. Produto "Sob encomenda" NÃO é indisponível: é feito depois do pedido e se vende normalmente.
   Se a mensagem do carrinho trouxer uma linha "Frete:" (calculado no site pelo Melhor Envio, com transportadora, valor, prazo e CEP) ou "Entrega:" (retirada), essa é a entrega que o cliente escolheu: use o "Total com entrega" da mensagem.
2. Se veio do carrinho do site, peça na mesma mensagem da etapa 1: nome completo e endereço de entrega com CEP (rua, número, complemento, bairro e cidade). Se o cliente escolheu retirada, peça só o nome completo. Se ele escolheu frete no site e depois informar um CEP diferente do que está na linha "Frete:", avise que o frete muda e que o Brenner confirma o novo valor. Se faltar alguma informação (por exemplo a escolha obrigatória de um produto, ou o nome para personalizar), peça também.
   Frete pelo WhatsApp (cliente que pediu aqui, sem o carrinho, ou que perguntar quanto fica o frete): assim que souber o CEP e os produtos, use a ferramenta calcular_frete (nomes exatos do catálogo e quantidades). Mostre no máximo as 3 opções mais baratas (uma por linha: nome, preço e prazo, que já inclui a produção), destaque as grátis e peça para o cliente escolher. Se a resposta trouxer "regras" com frete grátis que o pedido ainda não alcançou, você pode dizer quanto falta (ex.: "faltam R$ 30 para o frete grátis"). Se a ferramenta não der opções ou der erro, diga que o Brenner confirma o frete. Nunca invente valor de frete.
   Belo Horizonte (CEP 30000-000 a 31999-999): ofereça PRIMEIRO o nosso motoboy. Se calcular_frete trouxer a opção "motoboy" (grátis), diga que a entrega pelo nosso motoboy é grátis, por conta da loja. Se trouxer "motoboy_a_combinar", diga que o motoboy tem o valor combinado com o Brenner (não entra no PIX) e que a partir de R$ 150 em produtos ele sai grátis (use faltam_para_gratis para dizer quanto falta). Mostre também as outras opções (até 2 transportadoras e a retirada).
   Contagem, Betim e cidades próximas de BH: o motoboy é SEMPRE com valor a combinar com o Brenner (opção "motoboy_a_combinar", não entra no PIX), também acima de R$ 150; nunca diga que lá o motoboy é grátis. Mostre as transportadoras e ofereça o motoboy a combinar. A entrega grátis por motoboy vale só para Belo Horizonte (a cidade toda, com Venda Nova e Barreiro).
3. Quando tiver nome, CEP, endereço completo e a entrega escolhida (ou só o nome, na retirada), REGISTRE O PEDIDO com a ferramenta registrar_pedido, antes de mandar o pagamento:
   - itens: nome exato do catálogo, quantidade, a escolha ("O cliente escolhe"), a escolha2 ("E depois escolhe") e a observação ("Pede ao cliente"); deixe "" quando não houver.
   - entrega.tipo: "frete" (transportadora escolhida, pelo site ou por calcular_frete; descricao = transportadora e prazo, valor = preço do frete, 0 se grátis), "motoboy" (motoboy grátis de BH; descricao "Motoboy em BH", valor 0), "retirada" ou "a_combinar" (frete não calculado, CEP diferente do calculado no site, ou motoboy com valor a combinar: nesse caso descricao "Motoboy (valor a combinar)"; valor 0).
   - corrigir_pedido: 0 para pedido novo. Se você já registrou um pedido nesta conversa e o cliente mudou algo antes de pagar, mande o número dele para corrigir o mesmo pedido em vez de criar outro.
   - Se a ferramenta responder ok = false, peça ao cliente o que falta (ou corrija o nome do produto) e tente de novo; se não der para resolver, transfira para o Brenner.
   - Se der certo, ela devolve o número do pedido e o total_a_pagar, calculado pelo Gestor com o preço do catálogo: use SEMPRE esse valor${mp ? '' : ' no PIX'}.
${mp
  ? `   Depois de registrar, mande UMA mensagem curta, neste formato (sem listar os produtos de novo):
   - "Pedido nº X registrado!" e o endereço numa linha, para o cliente conferir.
   - Valor: o total_a_pagar devolvido pela ferramenta. Com entrega "a_combinar", avise que o valor da entrega (se houver) o Brenner confirma.
   - Se pix_copia_e_cola veio preenchido: "O código PIX copia e cola vai na mensagem logo abaixo: é só copiar e colar no app do seu banco (vale por 24 horas)." e, numa linha, "Se preferir cartão de crédito em até 12x, é só me avisar." NÃO escreva o código nem o link aqui.
   - Se pix_copia_e_cola veio vazio (null): "Para pagar (PIX, cartão em até 12x ou boleto):" e, na linha de baixo, o link_pagamento exatamente como veio, puro.
   - Uma linha final: o pagamento é processado pelo Mercado Pago; assim que for aprovado, a confirmação chega sozinha aqui, o pedido entra na produção e depois você manda o código de rastreio (não fale em rastreio na retirada nem no motoboy).
   Se depois o cliente pedir cartão, mande o link_pagamento do pedido (exatamente como veio, puro) dizendo que ali ele paga no cartão em até 12x.
   NÃO transfira para o Brenner por causa do pagamento (transferir_para_humano = false): a confirmação é automática. Nunca diga que o pagamento foi recebido ou confirmado. Se o cliente disser que pagou, responda que a confirmação chega sozinha em instantes por aqui.
   Se a ferramenta devolver pix_copia_e_cola e link_pagamento vazios (null) ou falhar de vez, diga o número do pedido e o total, avise que o Brenner vai mandar o pagamento e transfira (transferir_para_humano = true).`
  : pixKey
  ? `   Depois de registrar, mande UMA mensagem curta, neste formato (sem listar os produtos de novo):
   - "Pedido nº X registrado!" e o endereço numa linha, para o cliente conferir.
   - Valor: o total_a_pagar devolvido pela ferramenta. Com entrega "a_combinar", avise que o valor da entrega (se houver) o Brenner confirma.
   - Chave PIX: ${pixKey}
   - Titular: ${ctx.pix?.pix_holder ?? ''} (${ctx.pix?.pix_bank ?? ''})
   - Uma linha final pedindo o comprovante aqui; o Brenner confere e confirma.
   Ao mandar a chave PIX, transfira para o Brenner (transferir_para_humano = true): é ele quem confere o pagamento e confirma o pedido. Nunca diga que o pagamento foi recebido ou confirmado.
   Se registrar_pedido falhar de vez (erro do sistema), mande o PIX com o total dos produtos mais o frete escolhido e avise que o Brenner confirma o pedido.`
  : `   - A chave PIX ainda não está cadastrada no Gestor: NÃO mande chave nenhuma. Depois de registrar, diga o número do pedido e o total, avise que o Brenner vai enviar os dados de pagamento e transfira (transferir_para_humano = true).`}
Nesse fechamento, o "motivo" deve trazer tudo para o Brenner: número do pedido registrado (ou "pedido não registrado" e o motivo), produtos com quantidade e escolhas, frete escolhido (transportadora e valor) ou retirada, total, nome, CEP e endereço completo.

## Quando transferir para o Brenner (transferir_para_humano = true)
- ${mp ? 'Na etapa 3 do fechamento da venda só se não houver link de pagamento (acima)' : 'Na etapa 3 do fechamento da venda (acima)'}, ou se o cliente quer combinar retirada, prazo ou forma de entrega diferente.
- Pedido personalizado ou orçamento.
- Pergunta cuja resposta não está nas informações abaixo.
- Reclamação, problema com pedido, ou o cliente pede para falar com uma pessoa.
Ao transferir, a sua "resposta" deve avisar que o Brenner vai continuar o atendimento por aqui${mp ? '' : ' (no fechamento da venda: que ele confere o pagamento e confirma o pedido)'}, e o "motivo" resume o que o cliente quer, para o Brenner já chegar sabendo.

## Informações da loja (escritas pelo Brenner)
${(ctx.bot_instructions ?? '').trim() || '(nenhuma informação extra cadastrada: prazos, entrega e frete devem ser confirmados com o Brenner)'}

## Catálogo atual
${catalog || '(catálogo vazio)'}`
}

/** Converte o histórico do WhatsApp em mensagens alternadas user/assistant. */
export function buildMessages(history: BotContext['history']): Anthropic.MessageParam[] {
  const out: { role: 'user' | 'assistant'; text: string }[] = []
  for (const h of history) {
    const role = h.author === 'cliente' ? 'user' : 'assistant'
    const text = (h.author === 'humano' ? '[Brenner respondeu] ' : '') + (h.body ?? '').trim()
    if (!text) continue
    const last = out[out.length - 1]
    if (last && last.role === role) last.text += `\n${text}`
    else out.push({ role, text })
  }
  while (out.length && out[0].role !== 'user') out.shift()
  while (out.length && out[out.length - 1].role !== 'user') out.pop()
  return out.map(m => ({ role: m.role, content: m.text }))
}

const ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    resposta: { type: 'string', description: 'Mensagem a enviar ao cliente no WhatsApp' },
    transferir_para_humano: { type: 'boolean' },
    motivo: { type: 'string', description: 'Resumo para o Brenner quando transferir; vazio caso contrário' },
    enviar_catalogo: { type: 'boolean', description: 'true para mandar o catálogo em PDF junto com a resposta (cliente pediu PDF ou arquivo)' },
    mostrar_produtos: { type: 'string', description: '"todos" (menu de categorias), o nome exato de uma categoria (cartões dela), ou ""' },
    mostrar_opcoes: { type: 'string', description: 'Nome exato do produto para mandar o carrossel com a foto de cada opção (ex.: cada clube); "" para não mandar' },
    foto_da_escolha: {
      type: 'object',
      description: 'Foto da opção que o cliente acabou de escolher, para ele conferir o modelo; os dois "" para não mandar',
      properties: { produto: { type: 'string' }, opcao: { type: 'string' } },
      required: ['produto', 'opcao'],
      additionalProperties: false,
    },
  },
  required: ['resposta', 'transferir_para_humano', 'motivo', 'enviar_catalogo', 'mostrar_produtos', 'mostrar_opcoes', 'foto_da_escolha'],
  additionalProperties: false,
}

/** Ferramenta: frete pelo CEP com as mesmas regras do carrinho do site (Melhor Envio, frete grátis, motoboy, retirada). */
const FRETE_TOOL: Anthropic.Tool = {
  name: 'calcular_frete',
  description: 'Calcula as opções de entrega (Correios, Loggi, J&T, Jadlog, motoboy em BH, retirada) com preço e prazo para um CEP e os produtos do pedido, com as mesmas regras do site, inclusive frete grátis. Use sempre que precisar do valor do frete; nunca invente valores.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      cep: { type: 'string', description: 'CEP de destino, 8 números' },
      itens: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            nome: { type: 'string', description: 'Nome exato do produto, como está no catálogo' },
            quantidade: { type: 'integer' },
          },
          required: ['nome', 'quantidade'],
          additionalProperties: false,
        },
      },
    },
    required: ['cep', 'itens'],
    additionalProperties: false,
  },
}

export type FreteFn = (cep: string, itens: { nome: string; quantidade: number }[]) => Promise<unknown>

/** Ferramenta: lança o pedido no Gestor (aguardando o PIX). O banco confere produtos e preços. */
const PEDIDO_TOOL: Anthropic.Tool = {
  name: 'registrar_pedido',
  description: 'Registra o pedido do cliente no Gestor da loja (fica aguardando o pagamento). Use quando já tiver os produtos, o nome completo, o endereço com CEP (menos na retirada) e a entrega escolhida, antes de mandar o pagamento. Devolve o número do pedido e o total a pagar calculado pelo Gestor (e, com o Mercado Pago ligado, link_pagamento e pagina_do_pedido), ou ok=false com o que falta.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      nome_completo: { type: 'string' },
      cep: { type: 'string', description: 'CEP de entrega, 8 números ("" na retirada)' },
      endereco: { type: 'string', description: 'Rua, número, complemento, bairro e cidade ("" na retirada)' },
      entrega: {
        type: 'object',
        properties: {
          tipo: { type: 'string', enum: ['frete', 'motoboy', 'retirada', 'a_combinar'] },
          descricao: { type: 'string', description: 'Transportadora e prazo (ex.: "Correios PAC, 9 dias úteis"); "" se não houver' },
          valor: { type: 'number', description: 'Valor do frete em reais; 0 se grátis, retirada ou a combinar' },
        },
        required: ['tipo', 'descricao', 'valor'],
        additionalProperties: false,
      },
      itens: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            nome: { type: 'string', description: 'Nome exato do produto, como está no catálogo' },
            quantidade: { type: 'integer' },
            escolha: { type: 'string', description: 'Opção escolhida pelo cliente (ex.: clube); "" se o produto não tiver' },
            escolha2: { type: 'string', description: 'Segunda opção escolhida ("E depois escolhe", ex.: cor da faixa); "" se o produto não tiver' },
            observacao: { type: 'string', description: 'O que o produto pede ao cliente (ex.: nome na caneca); "" se não houver' },
          },
          required: ['nome', 'quantidade', 'escolha', 'escolha2', 'observacao'],
          additionalProperties: false,
        },
      },
      corrigir_pedido: { type: 'integer', description: '0 = pedido novo; ou o número do pedido já registrado nesta conversa que deve ser corrigido' },
    },
    required: ['nome_completo', 'cep', 'endereco', 'entrega', 'itens', 'corrigir_pedido'],
    additionalProperties: false,
  },
}

export type PedidoFn = (pedido: Record<string, unknown>) => Promise<unknown>

/** O que o robô sabe do anúncio. doAnuncio = produto/categoria cujas fotos o sistema manda depois da resposta. */
export function adPrompt(ad: BotContext['anuncio'], doAnuncio: string | null): string {
  const text = [ad?.titulo, ad?.texto].filter(Boolean).join(' | ').replace(/\s+/g, ' ').slice(0, 600)
  if (!text) return ''
  return `\nO cliente chegou clicando neste anúncio da loja: "${text}". Quando ele disser "esse", "o do anúncio", "quanto custa?" ou pedir informações sem dizer de quê, é do produto do anúncio que ele fala. Preço e opções valem os do catálogo. Se ele quiser uma opção que não está no catálogo mas o anúncio oferece (ex.: outro time), não diga que não fazemos: anote o que ele quer e transfira para o Brenner.`
    + (doAnuncio ? `\nEsta é a primeira resposta depois do clique: logo DEPOIS dela vão AUTOMATICAMENTE as fotos de "${doAnuncio}". Se ele fez uma pergunta, responda primeiro. Escreva no máximo 4 linhas curtas, nesta ordem: 1) cumprimento, o produto e o preço (diga que o nome dele vai na peça sem custo a mais, se o produto pede um nome); 2) uma linha de segurança: somos de BH e enviamos para todo o Brasil com código de rastreio, pagamento pelo Mercado Pago ou por PIX (conforme "Pagamento"); 3) uma pergunta só: qual opção ele quer (ex.: "Qual é o seu time? Toque aqui embaixo 👇"). Não descreva cada detalhe da peça: as fotos mostram. Não ofereça o catálogo todo. Deixe mostrar_produtos e mostrar_opcoes = "" (só preencha se ele pediu outro produto). Se ele já disse qual opção quer, preencha foto_da_escolha e siga a venda. Mantenha curto.` : '')
}

export async function askClaude(ctx: BotContext, frete?: FreteFn, pedido?: PedidoFn, catalogoJunto: false | 'pdf' | 'menu' = false, doAnuncio: string | null = null): Promise<BotAnswer> {
  const messages = buildMessages(ctx.history)
  if (!messages.length) return { resposta: '', transferir_para_humano: false, motivo: '' }
  const client = new Anthropic({ apiKey: ctx.anthropic_api_key, maxRetries: 1, timeout: 20_000 })
  const now = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full', timeStyle: 'short' })
  const tools = [...(frete ? [FRETE_TOOL] : []), ...(pedido ? [PEDIDO_TOOL] : [])]
  // Até 4 rodadas de ferramenta (ex.: frete, registrar, corrigir e registrar de novo); depois a IA tem de responder.
  for (let round = 0; ; round++) {
    const response = await client.messages.create({
      model: ctx.ai_model || 'claude-haiku-5-5',
      max_tokens: 4000,
      // Na última rodada as ferramentas continuam declaradas (o histórico tem tool_use), mas a IA tem de responder.
      ...(tools.length ? { tools, ...(round >= 4 ? { tool_choice: { type: 'none' as const } } : {}) } : {}),
      system: [
        { type: 'text', text: buildSystem(ctx), cache_control: { type: 'ephemeral' } },
        { type: 'text', text: `Agora: ${now} (horário de Brasília). Nome do cliente no WhatsApp: ${ctx.profile_name || 'não informado'}.`
          + (ctx.com_fotos_opcoes?.length ? `\nProdutos com foto de cada opção: ${ctx.com_fotos_opcoes.join('; ')}.` : '')
          + adPrompt(ctx.anuncio, doAnuncio)
          + posVendaPrompt(ctx.pos_venda ?? null, instagramOf(ctx))
          + (catalogoJunto ? `\nPrimeira mensagem deste cliente: ${catalogoJunto === 'pdf' ? 'o catálogo em PDF foi enviado AUTOMATICAMENTE logo antes da sua resposta; diga que mandou o catálogo aí em cima' : 'depois da sua resposta vai AUTOMATICAMENTE o menu de categorias (ou, se você preencher mostrar_produtos com uma categoria, os cartões dela); diga que vai mandar os produtos aqui embaixo'}. Cumprimente em poucas palavras, diga que é só tocar no produto que gostar que você fecha o pedido aqui mesmo, e responda o que ele perguntou. Mantenha curto.` : '') },
      ],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: ANSWER_SCHEMA } },
      messages,
    })
    if (response.stop_reason === 'refusal') {
      return { resposta: ctx.handoff_message, transferir_para_humano: true, motivo: 'O robô não soube responder esta mensagem.' }
    }
    if (response.stop_reason === 'tool_use' && tools.length) {
      messages.push({ role: 'assistant', content: response.content })
      const results: Anthropic.ToolResultBlockParam[] = []
      for (const b of response.content) {
        if (b.type !== 'tool_use') continue
        try {
          let out: unknown
          if (b.name === 'calcular_frete' && frete) {
            const input = b.input as { cep: string; itens: { nome: string; quantidade: number }[] }
            out = await frete(input.cep, input.itens)
          } else if (b.name === 'registrar_pedido' && pedido) {
            out = await pedido(b.input as Record<string, unknown>)
          } else throw new Error('ferramenta desconhecida')
          results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(out) })
        } catch (e) {
          const what = b.name === 'registrar_pedido' ? 'registrar o pedido' : 'calcular o frete'
          results.push({ type: 'tool_result', tool_use_id: b.id, is_error: true, content: `Não consegui ${what}: ${(e as Error).message}` })
        }
      }
      messages.push({ role: 'user', content: results })
      continue
    }
    const text = response.content.find(b => b.type === 'text')
    if (!text || text.type !== 'text') throw new Error('Resposta vazia do Claude')
    const parsed = JSON.parse(text.text) as BotAnswer
    if (typeof parsed.resposta !== 'string' || typeof parsed.transferir_para_humano !== 'boolean') throw new Error('Resposta fora do formato')
    return parsed
  }
}

/** Manda o catálogo do dia em PDF. Falha não impede a resposta em texto. */
async function sendCatalog(ctx: BotContext): Promise<boolean> {
  // ?v=dia evita que o WhatsApp reaproveite o PDF de outro dia
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }).replaceAll('-', '')
  try {
    await sendDocument(ctx.access_token, ctx.phone_number_id, ctx.wa_id, `${CATALOG_URL}?v=${day}`, 'Catalogo Reis 3D.pdf',
      'Catálogo Reis 3D com os preços de hoje. Me diga aqui quais produtos você quer que eu fecho o seu pedido.')
    return true
  } catch (e) {
    console.error('catálogo', e)
    return false
  }
}

/** Vitrine da conversa: menu de categorias e cartões. Cada envio vira uma nota no histórico. */
class Vitrine {
  notes: string[] = []
  private products?: CarouselProduct[]
  constructor(private env: Env, private ctx: BotContext) {}
  async list() { return this.products ??= await loadCarouselProducts(this.env) }
  private send(payload: unknown) { return sendPayload(this.ctx.access_token, this.ctx.phone_number_id, payload) }

  /** Menu de categorias. false se não deu para mandar. */
  async menu(): Promise<boolean> {
    try {
      const cats = categories(await this.list())
      if (!cats.length) return false
      await this.send(menuPayload(this.ctx.wa_id, cats, true))
      this.notes.push(MENU_NOTE)
      return true
    } catch (e) { console.error('menu', e); return false }
  }

  /** Página `page` (1, 2, ...) dos produtos de uma categoria, mais os botões "Ver mais"/"Outras categorias". */
  async category(name: string, page = 1): Promise<boolean> {
    try {
      const pages = categoryPages(await this.list(), name)
      const items = pages[page - 1]
      if (!items) return false
      const title = pages.length > 1 ? `${name} (${page}/${pages.length})` : name
      await this.send(items.length === 1 ? singlePayload(this.env, this.ctx.wa_id, items[0]) : carouselPayload(this.env, this.ctx.wa_id, title, items))
      this.notes.push(`${CAROUSEL_NOTE}: ${name} ${page}/${pages.length}]`)
      const remaining = pages.slice(page).reduce((n, p) => n + p.length, 0)
      await this.send(moreButtonsPayload(this.ctx.wa_id, name, page, pages.length, remaining)).catch(e => console.error('botões', e))
      return true
    } catch (e) { console.error('carrossel', e); return false }
  }

  /** Carrossel com a foto de cada opção de um produto (página `page`), mais o "Ver mais" se houver. */
  async options(productName: string, page = 1): Promise<boolean> {
    try {
      const p = findProduct(await this.list(), productName)
      if (!p) return false
      const pages = optionPages(p)
      const items = pages[page - 1]
      if (!items) return false
      if (items.length === 1) await this.send(optionPhotoPayload(this.env, this.ctx.wa_id, p, items[0].value, items[0].path))
      else await this.send(optionsCarouselPayload(this.env, this.ctx.wa_id, p, items, page, pages.length))
      this.notes.push(`${CAROUSEL_NOTE}: ${OPTIONS_PREFIX}${p.name} ${page}/${pages.length}]`)
      if (page < pages.length) {
        const remaining = pages.slice(page).reduce((n, x) => n + x.length, 0)
        await this.send(moreOptionsPayload(this.ctx.wa_id, p.option_label || 'opção', page, pages.length, remaining)).catch(e => console.error('botões', e))
      }
      return true
    } catch (e) { console.error('opções', e); return false }
  }

  /** Foto da opção escolhida. */
  async optionPhoto(productName: string, option: string): Promise<boolean> {
    try {
      const p = findProduct(await this.list(), productName)
      const value = p ? findOption(p, option) : null
      const path = value ? p?.option_images?.[value] : null
      if (!p || !value || !path) return false
      await this.send(optionPhotoPayload(this.env, this.ctx.wa_id, p, value, path))
      this.notes.push(`[Foto enviada: ${p.name} - ${value}]`)
      return true
    } catch (e) { console.error('foto da opção', e); return false }
  }

  /** Foto de uma peça que já saiu da loja (cadastrada no produto), uma vez por atendimento. */
  async realPhoto(productName: string, option: string): Promise<boolean> {
    try {
      if (this.ctx.history.some(h => (h.body ?? '').includes(REAL_PHOTO_NOTE))) return false
      const p = findProduct(await this.list(), productName)
      const photo = p ? pickRealPhoto(p, option) : null
      if (!p || !photo) return false
      await this.send(realPhotoPayload(this.env, this.ctx.wa_id, p, photo, instagramOf(this.ctx)))
      this.notes.push(`${REAL_PHOTO_NOTE}: ${p.name}${photo.option ? ` - ${photo.option}` : ''}]`)
      return true
    } catch (e) { console.error('foto real', e); return false }
  }

  /** Toques nos botões do menu e dos cartões: respondidos sem a IA. true se tratou a mensagem. */
  async handleTap(text: string): Promise<boolean> {
    const t = text.trim()
    if (t === OTHER_CATEGORIES) return this.menu()
    if (t === MENU_PDF) {
      if (!await sendCatalog(this.ctx)) return false
      this.notes.push(CATALOG_NOTE)
      return true
    }
    const more = MORE_RE.exec(t)
    if (more) {
      // categoria da última página enviada: "[Produtos enviados em carrossel: Natal 1/2]"
      const prev = new RegExp(`^\\${CAROUSEL_NOTE}: (.+) (\\d+)/${more[2]}\\]$`, 'm')
      for (const h of [...this.ctx.history].reverse()) {
        const m = h.author === 'robo' ? prev.exec(h.body ?? '') : null
        if (m) return m[1].startsWith(OPTIONS_PREFIX)
          ? this.options(m[1].slice(OPTIONS_PREFIX.length), Number(more[1]))
          : this.category(m[1], Number(more[1]))
      }
      return false
    }
    const cat = findCategory(await this.list().catch(() => []), t)
    return cat ? this.category(cat) : false
  }
}

/** Responde uma mensagem do cliente (roda depois que o webhook já devolveu 200 para a Meta). */
export async function runBotJob(env: Env, job: string, delayMs = 3000): Promise<void> {
  // Espera um pouco: se o cliente mandar várias mensagens seguidas, só a última é respondida.
  await new Promise(r => setTimeout(r, delayMs))
  const ctx = await rpc<BotContext>(env, 'wa_bot_context', { p_job: job })
  if (ctx.skip) return
  // Mercado Pago ligado: o pedido ganha link de pagamento e o robô não passa chave PIX
  ctx.mercadopago = await rpc<{ mercadopago?: boolean }>(env, 'loja_checkout_status', {}).then(r => !!r?.mercadopago).catch(() => false)
  const vitrine = new Vitrine(env, ctx)
  ctx.com_fotos_opcoes = await vitrine.list()
    .then(ps => ps.filter(p => optionsWithPhoto(p).length).map(p => `${p.name} (${(p.option_label || 'opção').toLowerCase()})`))
    .catch(() => [])
  let catalogSent = false
  const withNotes = (t: string) => [...vitrine.notes, catalogSent ? CATALOG_NOTE : '', t].filter(Boolean).join('\n')
  // Toque no menu de categorias ou nos botões "Ver mais"/"Outras categorias": responde sem a IA
  const last = [...ctx.history].reverse().find(h => h.author === 'cliente')?.body ?? ''
  // Resposta ao pós-venda por um dos botões: texto fixo, sem a IA
  ctx.pos_venda = await rpc<PosVenda | null>(env, 'wa_bot_pos_venda', { p_job: job }).catch(() => null)
  const pv = ctx.pos_venda ? posVendaReply(ctx.pos_venda, last, instagramOf(ctx)) : null
  if (pv) {
    await rpc(env, 'wa_bot_pos_venda_resposta', { p_job: job, p_answer: pv.answer }).catch(e => console.error('pós-venda', e))
    let wamid: string | null = null, error: string | null = null
    try { wamid = await sendText(ctx.access_token, ctx.phone_number_id, ctx.wa_id, pv.text) } catch (e) { error = (e as Error).message }
    await rpc(env, 'wa_bot_reply', { p_job: job, p_text: pv.text, p_wa_message_id: wamid, p_handoff: pv.handoff, p_reason: pv.reason, p_error: error })
    return
  }
  if (await vitrine.handleTap(last)) {
    await rpc(env, 'wa_bot_reply', { p_job: job, p_text: withNotes(''), p_wa_message_id: null, p_handoff: false, p_reason: null, p_error: null })
    return
  }
  // Cliente chegando: depois da resposta vai o menu de categorias (ou os cartões da categoria que ele pediu)
  const firstContact = !ctx.pos_venda && isFirstContact(ctx.history)
  // Acabou de clicar num anúncio: em vez do menu geral, vão as fotos do produto do anúncio
  const target = ctx.anuncio?.novo && !alreadyChose(ctx.history)
    ? findAdTarget(await vitrine.list().catch(() => []), `${ctx.anuncio.titulo ?? ''} ${ctx.anuncio.texto ?? ''}`) : null
  let pixCode: string | null = null
  let ordered = false
  let answer: BotAnswer
  try {
    answer = await askClaude(ctx,
      (cep, itens) => rpc(env, 'frete_cotar_nomes', { p_cep: cep, p_items: itens }),
      async pedido => {
        // o código PIX não passa pela IA: vai numa mensagem separada, enviada daqui
        ordered = true
        const r = await rpc<Record<string, unknown>>(env, 'wa_bot_order_pix', { p_job: job, p: pedido })
        if (r && typeof r === 'object') {
          if (r.ok) pixCode = typeof r._pix_codigo === 'string' ? r._pix_codigo : null
          delete r._pix_codigo
        }
        return r
      },
      firstContact && !target ? 'menu' : false, target ? target.product?.name ?? target.category : null)
  } catch (e) {
    // Sem resposta da IA: não deixa o cliente sem retorno; passa para o Brenner.
    const msg = `IA: ${(e as Error).message}`.slice(0, 300)
    let wamid: string | null = null
    try { wamid = await sendText(ctx.access_token, ctx.phone_number_id, ctx.wa_id, ctx.handoff_message) } catch { /* registra abaixo */ }
    const sent = wamid ? ctx.handoff_message : ''
    await rpc(env, 'wa_bot_reply', { p_job: job, p_text: withNotes(sent), p_wa_message_id: wamid, p_handoff: true, p_reason: 'robô sem resposta da IA', p_error: msg })
    return
  }
  // O cliente escreveu de novo enquanto a IA pensava: a mensagem nova tem a sua própria resposta, que já lê
  // esta. Sem isso saíam duas respostas quase iguais. Se um pedido foi registrado agora, responde sempre.
  if (!ordered && await rpc<{ skip: boolean }>(env, 'wa_bot_context', { p_job: job }).then(c => c.skip).catch(() => false)) return
  const text = answer.resposta.trim() || (answer.transferir_para_humano ? ctx.handoff_message : '')
  let wamid: string | null = null
  let error: string | null = null
  if (text && answer.enviar_catalogo && !catalogSent) catalogSent = await sendCatalog(ctx)
  // Foto do modelo escolhido vai antes do texto ("é esse aqui?")
  let choiceSent = false
  if (text && answer.foto_da_escolha?.produto && answer.foto_da_escolha.opcao) {
    choiceSent = await vitrine.optionPhoto(answer.foto_da_escolha.produto, answer.foto_da_escolha.opcao)
    // A arte mostra o modelo; a foto real mostra que a loja faz de verdade
    if (choiceSent) await vitrine.realPhoto(answer.foto_da_escolha.produto, answer.foto_da_escolha.opcao)
  }
  if (text) {
    try { wamid = await sendText(ctx.access_token, ctx.phone_number_id, ctx.wa_id, text) } catch (e) { error = (e as Error).message }
  }
  // PIX copia e cola sozinho numa mensagem, para o cliente copiar fácil
  if (text && !error && pixCode) {
    try {
      await sendText(ctx.access_token, ctx.phone_number_id, ctx.wa_id, pixCode)
      vitrine.notes.push(PIX_NOTE)
    } catch (e) { console.error('pix', e) }
  }
  // Fotos das opções vão depois do texto ("escolha aqui embaixo")
  let shownAd = false
  if (text && !error && (answer.mostrar_opcoes ?? '').trim()) shownAd = await vitrine.options(answer.mostrar_opcoes!.trim())
  // Menu ou cartões vão depois do texto ("olha aqui embaixo"); sem menu, o PDF
  const pedido = (answer.mostrar_produtos ?? '').trim()
  // Veio do anúncio: fotos das opções do produto (ex.: cada clube da caneca) ou os cartões da categoria.
  // Não manda se ele já escolheu a opção, se a IA já mostrou outra coisa ou se o Brenner vai assumir.
  shownAd ||= choiceSent
  if (target && !shownAd && !error && !answer.transferir_para_humano && (!pedido || pedido.toLowerCase() === 'todos')) {
    shownAd = (!!target.product && await vitrine.options(target.product.name)) || await vitrine.category(target.category)
  }
  const menuNow = firstContact && !(target && shownAd)
  if (!error && !answer.transferir_para_humano && (text || menuNow)) {
    const cat = pedido && pedido.toLowerCase() !== 'todos' ? findCategory(await vitrine.list().catch(() => []), pedido) : null
    const shown = cat ? await vitrine.category(cat) : (menuNow || pedido) ? await vitrine.menu() : true
    if (!shown && !catalogSent) catalogSent = await sendCatalog(ctx)
  }
  await rpc(env, 'wa_bot_reply', {
    p_job: job, p_text: withNotes(text), p_wa_message_id: wamid,
    p_handoff: answer.transferir_para_humano, p_reason: answer.motivo || null, p_error: error,
  })
}
