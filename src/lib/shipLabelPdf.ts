// A mesma etiqueta dos Correios em arquivo PDF, para imprimir em outro computador.
import { jsPDF } from 'jspdf'
import { LABEL_SIZE, addressFontSize, cepText, cityText, productLines, type LabelAddress, type LabelData } from './shipLabel'

const PT = 25.4 / 72 // 1 pt em mm
// a fonte padrão do PDF só tem os caracteres do português: troca aspas e traços especiais e tira emojis
const clean = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\u0020-\u007e\u00a0-\u00ff]/gu, '').replace(/ {2,}/g, ' ').trim()

export function buildLabelPdf(d: LabelData): jsPDF {
  const a4 = d.paper === 'a4'
  const [w, h] = LABEL_SIZE[d.paper]
  const doc = new jsPDF({ unit: 'mm', format: a4 ? 'a4' : [w, h], orientation: 'portrait' })
  doc.setProperties({ title: `Etiqueta pedido ${d.number}` })
  const x0 = a4 ? 10 : 0, y0 = a4 ? 10 : 0, pad = 4
  const left = x0 + pad, right = x0 + w - pad, bottom = y0 + h - pad
  if (a4) { doc.setLineWidth(0.3); doc.setLineDashPattern([1.5, 1], 0); doc.rect(x0, y0, w, h); doc.setLineDashPattern([], 0) }

  interface Line { text: string; size: number; bold: boolean; after?: { text: string; size: number } }
  const wrap = (text: string, size: number, bold: boolean, width: number, max = 9): Line[] => {
    const t = clean(text)
    if (!t) return []
    doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size)
    return (doc.splitTextToSize(t, width) as string[]).slice(0, max).map(l => ({ text: l, size, bold }))
  }
  const address = (a: LabelAddress, size: number, width: number, big: boolean): Line[] => {
    const cep: Line = { text: cepText(a), size: big ? size * 1.35 : size, bold: big }
    const city = clean(cityText(a))
    doc.setFont('helvetica', cep.bold ? 'bold' : 'normal'); doc.setFontSize(cep.size)
    const cepW = doc.getTextWidth(cep.text + ' ')
    doc.setFont('helvetica', 'bold'); doc.setFontSize(size)
    const fits = cepW + doc.getTextWidth(city) <= width
    return [...wrap(a.nome, big ? size * 1.15 : size, true, width), ...wrap(a.rua, size, false, width), ...wrap(a.complemento, size, false, width),
      fits ? { ...cep, after: { text: city, size } } : cep, ...(fits ? [] : wrap(city, size, true, width))]
  }
  const height = (ls: Line[]) => ls.reduce((s, l) => s + l.size * PT * 1.3, 0)
  const draw = (ls: Line[], x: number, y: number) => {
    for (const l of ls) {
      const base = y + l.size * PT
      doc.setFont('helvetica', l.bold ? 'bold' : 'normal'); doc.setFontSize(l.size); doc.text(l.text, x, base)
      if (l.after) { const dx = doc.getTextWidth(l.text + ' '); doc.setFont('helvetica', 'bold'); doc.setFontSize(l.after.size); doc.text(l.after.text, x + dx, base) }
      y += l.size * PT * 1.3
    }
  }

  // de baixo para cima: remetente, conteúdo e o que sobra é do destinatário
  const from: Line[] = [{ text: 'REMETENTE', size: 9, bold: true }, ...address(d.from, 10, right - left, false)]
  let y = bottom - height(from)
  draw(from, left, y)
  y -= 2; doc.setLineWidth(0.3); doc.line(left, y, right, y); y -= 2

  const to: Line[] = [{ text: 'DESTINATÁRIO', size: 11, bold: true }, ...address(d.to, addressFontSize(d), right - left - 6, true)]
  const toMin = height(to) + 6
  const title: Line = { text: `CONTEÚDO · PEDIDO Nº ${d.number}`, size: 9, bold: true }
  const prod = productLines(d).flatMap(l => wrap(l, 9, false, right - left, 2))
  while (prod.length && y - height([title, ...prod]) - 3 - (y0 + pad) < toMin) prod.splice(prod.length > 1 && prod.at(-1)!.text.startsWith('+ ') ? -2 : -1, 1) // mantém o "+ N outros itens"
  if (prod.length) { y -= height([title, ...prod]); draw([title, ...prod], left, y); y -= 3 }

  doc.setLineWidth(0.7); doc.rect(left, y0 + pad, right - left, y - y0 - pad)
  draw(to, left + 3, y0 + pad + 3)
  return doc
}

export function downloadLabelPdf(d: LabelData) { buildLabelPdf(d).save(`etiqueta-correios-pedido-${d.number}.pdf`) }
