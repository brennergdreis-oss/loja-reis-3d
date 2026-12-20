import { useEffect, type ReactNode } from 'react'
import { Link, NavLink, useParams } from 'react-router-dom'
import { formatPhone, waLink } from '../lib/format'
import { useStoreSettings } from '../lib/useStoreSettings'
import type { StoreSettings } from '../lib/types'

interface Topic { title: string; intro: string; body: (s: StoreSettings, wa: string) => ReactNode }

const TOPICS: Record<string, Topic> = {
  duvidas: {
    title: 'Dúvidas frequentes',
    intro: 'As perguntas que mais recebemos. Não achou a sua? Chame a gente no WhatsApp.',
    body: (s, wa) => (
      <div className="faq">
        <details open><summary>Como faço uma compra?</summary>
          <p>Escolha o produto, selecione a opção (quando houver) e a quantidade e clique em "Adicionar ao carrinho". No carrinho, calcule o frete pelo CEP e clique em "Finalizar compra". Você informa seus dados e o endereço e paga ali mesmo.</p></details>
        <details><summary>Quais são as formas de pagamento?</summary>
          <p>PIX e cartão de crédito, pelo Mercado Pago. O pagamento abre numa página segura do Mercado Pago e a confirmação aparece sozinha na página do seu pedido.</p></details>
        <details><summary>Os produtos estão prontos ou são feitos sob encomenda?</summary>
          <p>A maioria das peças é impressa sob encomenda, especialmente para você. Os produtos marcados como "Sob encomenda" começam a ser produzidos depois da confirmação do pagamento. O prazo de entrega mostrado no carrinho já soma os dias de produção.</p></details>
        <details><summary>De que material são as peças?</summary>
          <p>Imprimimos principalmente em PLA, um plástico de origem vegetal, leve e resistente para decoração e uso no dia a dia. Por ser PLA, evite deixar a peça no sol forte, dentro do carro ou perto de fontes de calor, porque ela pode deformar.</p></details>
        <details><summary>A peça é igual à foto?</summary>
          <p>As fotos e artes mostram o modelo e as cores. Como cada peça é impressa camada por camada, podem existir pequenas variações de tom e as linhas finas típicas da impressão 3D. Medidas, quando informadas, estão na descrição ou na arte do produto.</p></details>
        <details><summary>Vocês fazem peças personalizadas?</summary>
          <p>Sim! Mande sua ideia, foto ou medidas pelo <a href={wa} target="_blank" rel="noopener">WhatsApp {formatPhone(s.whatsapp)}</a> e fazemos um orçamento.</p></details>
        <details><summary>Entregam para a minha cidade?</summary>
          <p>Enviamos para todo o Brasil. Digite o seu CEP no carrinho para ver as opções, os valores e os prazos. Veja mais em <Link to="/ajuda/entregas">Entregas e prazos</Link>.</p></details>
        <details><summary>Como acompanho o meu pedido?</summary>
          <p>Depois de finalizar, você vai para a página do pedido, que mostra o pagamento e o andamento. Ela fica salva neste aparelho, e você também acompanha de qualquer lugar em <Link to="/acompanhar">Acompanhar pedido</Link>, com o número do pedido e o telefone. Também avisamos pelo WhatsApp.</p></details>
        <details><summary>Posso trocar ou devolver?</summary>
          <p>Sim. Veja como em <Link to="/ajuda/trocas">Trocas e devoluções</Link>.</p></details>
      </div>
    ),
  },
  entregas: {
    title: 'Entregas e prazos',
    intro: 'Como calculamos o frete e quando o seu pedido chega.',
    body: (s, wa) => (<>
      <h2>Frete</h2>
      <p>O frete é calculado no carrinho pelo seu CEP, com as opções dos Correios e de transportadoras parceiras. Você escolhe a opção que preferir antes de pagar. Quando há frete grátis para a sua região, o carrinho mostra quanto falta para ganhar.</p>
      <h2>Prazo</h2>
      <p>O prazo mostrado em cada opção de entrega já inclui os dias de produção da peça. Ele começa a contar a partir da confirmação do pagamento.</p>
      <h2>Retirada</h2>
      <p>Quando a opção de retirada aparece no carrinho, ela não tem custo. Combinamos o dia e o local com você pelo WhatsApp.</p>
      <h2>Acompanhamento</h2>
      <p>Em <Link to="/acompanhar">Acompanhar pedido</Link> você informa o número do pedido e o telefone usado na compra e vê cada etapa: pedido recebido, em produção, pronto, saiu para entrega e entregue. Quando o pedido é enviado, o código de rastreio aparece lá também.</p>
      <h2>Endereço e recebimento</h2>
      <p>Confira o endereço com atenção ao finalizar a compra. Se precisar corrigir algo, fale com a gente pelo <a href={wa} target="_blank" rel="noopener">WhatsApp {formatPhone(s.whatsapp)}</a> o quanto antes, de preferência antes do envio.</p>
    </>),
  },
  trocas: {
    title: 'Trocas e devoluções',
    intro: 'Queremos que você fique feliz com a sua peça. Se algo não saiu como esperado, a gente resolve.',
    body: (s, wa) => (<>
      <h2>Desistência da compra</h2>
      <p>Nas compras feitas pelo site, você pode desistir em até 7 dias corridos a partir do recebimento, como garante o Código de Defesa do Consumidor (art. 49). A peça deve voltar sem sinais de uso e, se possível, na embalagem original. Devolvemos o valor pago pelo mesmo meio de pagamento.</p>
      <h2>Peça com defeito ou danificada no transporte</h2>
      <p>Se a peça chegar quebrada, com defeito de impressão ou diferente do que você pediu, avise em até 7 dias após o recebimento, com fotos da peça e da embalagem. Fazemos uma nova peça ou devolvemos o valor. Defeitos que aparecerem depois também podem ser comunicados dentro do prazo de garantia legal de 90 dias.</p>
      <h2>O que não é defeito</h2>
      <p>Pequenas variações de cor e as linhas finas de camada são características da impressão 3D. Peças de PLA deformadas por calor (sol forte, carro fechado, perto do fogão) não entram como defeito.</p>
      <h2>Como pedir</h2>
      <p>Chame no <a href={wa} target="_blank" rel="noopener">WhatsApp {formatPhone(s.whatsapp)}</a> com o número do pedido e as fotos{s.email ? <>, ou escreva para <a href={`mailto:${s.email}`}>{s.email}</a></> : null}. Explicamos como enviar a peça de volta.</p>
    </>),
  },
  termos: {
    title: 'Termos de compra',
    intro: 'As regras que valem para as compras na loja.',
    body: (s, wa) => (<>
      <h2>Quem vende</h2>
      <p>{s.company_name}, loja {s.store_name}. Atendimento pelo <a href={wa} target="_blank" rel="noopener">WhatsApp {formatPhone(s.whatsapp)}</a>{s.email ? <> e pelo e-mail <a href={`mailto:${s.email}`}>{s.email}</a></> : null}.</p>
      <h2>Preços</h2>
      <p>Os preços estão em reais e valem no momento da compra. O total do pedido é conferido de novo ao finalizar, com o preço atual de cada produto e o frete escolhido.</p>
      <h2>Pedido e pagamento</h2>
      <p>O pedido é registrado ao finalizar a compra e confirmado quando o pagamento é aprovado pelo Mercado Pago. A produção das peças sob encomenda começa depois dessa confirmação.</p>
      <h2>Produtos</h2>
      <p>As peças são feitas em impressão 3D. Fotos e artes são ilustrativas do modelo; pequenas variações de cor e acabamento fazem parte do processo. Siga os cuidados com calor indicados em <Link to="/ajuda/duvidas">Dúvidas frequentes</Link>.</p>
      <h2>Entrega, trocas e privacidade</h2>
      <p>Veja <Link to="/ajuda/entregas">Entregas e prazos</Link>, <Link to="/ajuda/trocas">Trocas e devoluções</Link> e a nossa <a href="/privacidade">Política de privacidade</a>.</p>
    </>),
  },
}

const ORDER = ['duvidas', 'entregas', 'trocas', 'termos'] as const

export default function HelpPage() {
  const { topic = 'duvidas' } = useParams()
  const s = useStoreSettings()
  const t = TOPICS[topic]
  const wa = waLink(s.whatsapp, 'Olá! Tenho uma dúvida.')
  useEffect(() => { document.title = `${t?.title ?? 'Ajuda'} | ${s.store_name}` }, [t, s])

  if (!t) return <div className="empty"><p>Página não encontrada.</p><Link to="/ajuda/duvidas" className="btn">Ver dúvidas frequentes</Link></div>

  return (
    <section className="info-page help-page">
      <nav className="help-tabs" aria-label="Ajuda">
        {ORDER.map(k => <NavLink key={k} to={`/ajuda/${k}`} className="chip">{TOPICS[k].title}</NavLink>)}
        <a className="chip" href="/privacidade">Privacidade</a>
      </nav>
      <header className="info-head">
        <span className="kicker">Ajuda</span>
        <h1>{t.title}</h1>
        <p>{t.intro}</p>
      </header>
      <div className="panel info-body">{t.body(s, wa)}</div>
      <div className="help-contact">
        <p>Ainda com dúvida?</p>
        <a className="btn btn-whats" href={wa} target="_blank" rel="noopener">Falar no WhatsApp</a>
      </div>
    </section>
  )
}
