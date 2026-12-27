/** Pós-venda em aberto nesta conversa (wa_bot_pos_venda, migração 0039). */
export interface PosVenda {
  pedido: number; nome: string; link: string
  resposta: 'recebido' | 'nao_recebeu' | 'problema' | null
  ja_enviou: boolean; rastreio: string | null; rastreio_link: string | null
}

/** Botões da pergunta de pós-venda: iguais em pos_venda_send (banco) e no modelo aprovado pela Meta. */
export const POS_VENDA_BUTTONS = ['Recebi, tudo certo!', 'Ainda não recebi', 'Tive um problema'] as const

export interface PosVendaReply { answer: NonNullable<PosVenda['resposta']>; text: string; handoff: boolean; reason: string | null }

/** Resposta fixa para o toque num dos botões. null = não foi um botão do pós-venda. */
export function posVendaReply(pv: PosVenda, message: string, instagram: string): PosVendaReply | null {
  const t = message.trim()
  if (t === POS_VENDA_BUTTONS[0]) {
    return {
      answer: 'recebido', handoff: false, reason: null,
      text: pv.ja_enviou
        ? `Que bom, ${pv.nome}! Obrigado pela confiança e pelo depoimento. 🧡`
        : `Que bom, ${pv.nome}! Obrigado pela confiança. 🧡\n\nPode contar como foi? Leva 1 minutinho, e uma foto da peça ajuda muito:\n${pv.link}\n\nSe você autorizar, publicamos no nosso site e no Instagram. E se postar a peça, marca a gente: @${instagram} 📸`,
    }
  }
  if (t === POS_VENDA_BUTTONS[1]) {
    return {
      answer: 'nao_recebeu', handoff: true, reason: `Pós-venda: cliente disse que ainda não recebeu o pedido nº ${pv.pedido}.`,
      text: `Obrigado por avisar, ${pv.nome}! ${pv.rastreio ? `O código de rastreio é *${pv.rastreio}*: ${pv.rastreio_link}\n\n` : ''}O Brenner vai verificar a entrega do pedido nº ${pv.pedido} e te responde por aqui.`,
    }
  }
  if (t === POS_VENDA_BUTTONS[2]) {
    return {
      answer: 'problema', handoff: true, reason: `Pós-venda: cliente teve um problema com o pedido nº ${pv.pedido}.`,
      text: `Sinto muito, ${pv.nome}. Me conta o que aconteceu com o pedido nº ${pv.pedido}? Se puder, mande uma foto também. O Brenner vai ver e resolver com você por aqui.`,
    }
  }
  return null
}

/** O que a IA precisa saber quando o cliente responde o pós-venda escrevendo, sem tocar nos botões. */
export function posVendaPrompt(pv: PosVenda | null, instagram: string): string {
  if (!pv) return ''
  return `\nPós-venda: a loja perguntou a este cliente se ele já recebeu o pedido nº ${pv.pedido} e se veio tudo certo. Se a mensagem dele for sobre isso:`
    + `\n- Se recebeu e gostou: agradeça em poucas palavras. ${pv.ja_enviou ? 'Ele já enviou o depoimento: não peça de novo.' : `Se você ainda não mandou o link do depoimento nesta conversa, peça para ele contar como foi e mandar uma foto por este link, copiado exatamente: ${pv.link} . Diga que, com a autorização dele, publicamos no site e no Instagram, e convide a marcar @${instagram}. Este link pode ser enviado.`}`
    + (pv.ja_enviou ? '' : '\n- Se ele mandar uma foto da peça aqui: agradeça e peça para anexar pelo mesmo link, porque é lá que ele autoriza a publicação.')
    + `\n- Se ainda não recebeu, ou se houve defeito, erro ou insatisfação: peça desculpas, não peça depoimento e transfira para o Brenner.${pv.rastreio ? ` Código de rastreio: ${pv.rastreio} (${pv.rastreio_link}).` : ''}`
    + '\nNão ofereça produtos nem mostre o menu nessa conversa, a não ser que ele peça. Se ele falar de outro assunto, atenda normalmente.'
}
