import { money } from './format'

export interface StoryInfo {
  imageUrl: string
  name: string
  price: number
  /** Mostrar nome e preço (desligue se a foto já for uma arte com o preço). */
  showText: boolean
  site: string
  whatsapp: string
  instagram: string
}

const W = 1080, H = 1920

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Não foi possível carregar a foto do produto.'))
    img.src = url
  })
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** Quebra o texto em até maxLines linhas que caibam em maxWidth. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let cur = ''
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w
    if (ctx.measureText(test).width <= maxWidth || !cur) cur = test
    else { lines.push(cur); cur = w }
  }
  if (cur) lines.push(cur)
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines)
    let last = kept[maxLines - 1]
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1)
    kept[maxLines - 1] = `${last.trimEnd()}…`
    return kept
  }
  return lines
}

function formatPhone(digits: string): string {
  const d = digits.replace(/\D/g, '').replace(/^55/, '')
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`
  return digits
}

/** Monta a imagem do Story (1080x1920, formato vertical do Instagram) a partir da foto do produto. */
export async function renderStory(info: StoryInfo): Promise<Blob> {
  const img = await loadImage(info.imageUrl)
  const canvas = document.createElement('canvas')
  canvas.width = W; canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Não foi possível gerar a imagem do Story.')
  const font = (weight: number, size: number) => `${weight} ${size}px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`

  // Fundo: a própria foto ampliada e desfocada, escurecida
  const cover = Math.max(W / img.width, H / img.height)
  ctx.filter = 'blur(40px)'
  ctx.drawImage(img, (W - img.width * cover) / 2, (H - img.height * cover) / 2, img.width * cover, img.height * cover)
  ctx.filter = 'none'
  const shade = ctx.createLinearGradient(0, 0, 0, H)
  shade.addColorStop(0, 'rgba(11,18,32,.70)')
  shade.addColorStop(0.5, 'rgba(11,18,32,.45)')
  shade.addColorStop(1, 'rgba(11,18,32,.88)')
  ctx.fillStyle = shade; ctx.fillRect(0, 0, W, H)

  // Topo: nome da loja
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#ff8a1f'; ctx.font = font(800, 44)
  ctx.fillText('REIS IMPRESSÃO 3D', W / 2, 190)
  ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.font = font(500, 34)
  ctx.fillText('Peças feitas sob medida em impressão 3D', W / 2, 245)

  // Foto do produto, inteira, num quadro arredondado
  const box = 920, maxH = info.showText ? 1000 : 1240
  const fit = Math.min(box / img.width, maxH / img.height)
  const iw = img.width * fit, ih = img.height * fit
  const ix = (W - iw) / 2, iy = info.showText ? 310 + (maxH - ih) / 2 : 330 + (maxH - ih) / 2
  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 50; ctx.shadowOffsetY = 18
  roundRect(ctx, ix, iy, iw, ih, 36); ctx.fillStyle = '#fff'; ctx.fill()
  ctx.restore()
  ctx.save(); roundRect(ctx, ix, iy, iw, ih, 36); ctx.clip(); ctx.drawImage(img, ix, iy, iw, ih); ctx.restore()

  let y = iy + ih + 110
  if (info.showText) {
    ctx.fillStyle = '#fff'; ctx.font = font(800, 64)
    for (const line of wrap(ctx, info.name, 940, 2)) { ctx.fillText(line, W / 2, y); y += 76 }
    // Selo de preço
    const label = money(info.price)
    ctx.font = font(900, 72)
    const pw = ctx.measureText(label).width + 110, ph = 116
    y -= 30
    roundRect(ctx, (W - pw) / 2, y, pw, ph, ph / 2); ctx.fillStyle = '#ff6a00'; ctx.fill()
    ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(label, W / 2, y + ph / 2 + 4)
    ctx.textBaseline = 'alphabetic'
  }

  // Rodapé: como comprar
  const fy = H - 270
  ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.font = font(600, 40)
  ctx.fillText('Veja este e outros produtos na loja', W / 2, fy)
  ctx.fillStyle = '#ff8a1f'; ctx.font = font(900, 64)
  ctx.fillText(info.site, W / 2, fy + 80)
  ctx.font = font(600, 36); ctx.fillStyle = '#25d366'
  ctx.fillText(`WhatsApp ${formatPhone(info.whatsapp)}`, W / 2, fy + 145)
  ctx.fillStyle = 'rgba(255,255,255,.85)'
  ctx.fillText(`@${info.instagram.replace(/^@/, '')}`, W / 2, fy + 195)

  const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/jpeg', 0.9))
  if (!blob) throw new Error('Não foi possível gerar a imagem do Story.')
  return blob
}
