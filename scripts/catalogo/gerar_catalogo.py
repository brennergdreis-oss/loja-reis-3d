"""Gera o catálogo em PDF da Loja Reis 3D a partir dos produtos publicados no banco.

Roda todo dia no GitHub Actions (.github/workflows/catalogo.yml) e pode ser rodado à mão:
    python scripts/catalogo/gerar_catalogo.py saida/catalogo.pdf

Lê só dados públicos (chave publicável do Supabase): produtos publicados, categorias e fotos.
Não mostra designer nem MakerWorld.
"""
import io
import json
import os
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

from PIL import Image
from reportlab.lib.colors import HexColor, white
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.pdfgen import canvas

SUPA_URL = os.environ.get('SUPABASE_URL', 'https://oaiziymxtlywkrgchjku.supabase.co')
SUPA_KEY = os.environ.get('SUPABASE_KEY', 'sb_publishable_flP93fs5k2rSgTn3eeSplQ_4kqFOUtK')
SITE = 'https://reis3d.com.br'
WHATSAPP = '(31) 2880-0363'
WHATSAPP_LINK = 'https://wa.me/553128800363'
INSTAGRAM = '@reis.impressao3d'

ORANGE = HexColor('#ff5a00')
DARK = HexColor('#1d1d24')
GREY = HexColor('#6b6b76')
LIGHT = HexColor('#f4f1ee')
GREEN = HexColor('#1e8a4c')
BLUE = HexColor('#2f5fb3')

W, H = 595, 1000  # mais alta que A4: 3 linhas de produtos por página, boa para ler no celular
COLS = 3
RATIO = 1.2  # altura da foto / largura
TEXT_H = 74  # área de nome, preço e botão abaixo da foto
M = 28  # margem


def get_json(path: str):
    req = urllib.request.Request(f'{SUPA_URL}/rest/v1/{path}', headers={'apikey': SUPA_KEY, 'Authorization': f'Bearer {SUPA_KEY}'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def get_photo(image_path: str, max_w: int = 480) -> ImageReader | None:
    url = f'{SUPA_URL}/storage/v1/object/public/product-images/{urllib.request.quote(image_path)}'
    try:
        with urllib.request.urlopen(url, timeout=30) as r:
            img = Image.open(io.BytesIO(r.read())).convert('RGB')
    except Exception as e:  # foto com problema não derruba o catálogo
        print(f'foto falhou: {image_path}: {e}', file=sys.stderr)
        return None
    if img.width > max_w:
        img = img.resize((max_w, round(img.height * max_w / img.width)), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, 'JPEG', quality=78, optimize=True)
    buf.seek(0)
    return ImageReader(buf)


def brl(v) -> str:
    return 'R$ ' + f'{float(v):,.2f}'.replace(',', 'X').replace('.', ',').replace('X', '.')


def load_products():
    products = get_json('products?select=name,slug,price,available,image_path,category:categories(name,sort_order)'
                        '&published=eq.true&order=name')
    def key(p):
        c = p.get('category') or {}
        return (c.get('sort_order') if c.get('sort_order') is not None else 999, c.get('name') or 'zzz', p['name'])
    return sorted(products, key=key)


def header(c: canvas.Canvas, first: bool, today: str):
    if first:
        c.setFillColor(DARK)
        c.rect(0, H - 160, W, 160, stroke=0, fill=1)
        c.setFillColor(ORANGE)
        c.rect(0, H - 166, W, 6, stroke=0, fill=1)
        c.setFillColor(white)
        c.setFont('Helvetica-Bold', 30)
        c.drawString(M, H - 62, 'Catálogo Reis 3D')
        c.setFont('Helvetica', 13)
        c.drawString(M, H - 84, 'Decoração, presentes e brinquedos impressos em 3D')
        c.setFillColor(ORANGE)
        c.setFont('Helvetica-Bold', 13)
        c.drawString(M, H - 112, 'Toque em "Pedir pelo WhatsApp" e a gente fecha seu pedido por lá')
        c.linkURL(WHATSAPP_LINK, (M, H - 118, W - M, H - 100), relative=0)
        c.setFillColor(HexColor('#c9c9d1'))
        c.setFont('Helvetica', 10)
        c.drawString(M, H - 132, f'WhatsApp {WHATSAPP}: escolha os produtos, a gente calcula o frete e você paga por PIX')
        c.drawString(M, H - 145, 'ou cartão em até 12x. Também dá para comprar direto no site reis3d.com.br.')
        c.linkURL(WHATSAPP_LINK, (M, H - 150, W - M, H - 140), relative=0)
        c.setFillColor(GREY)
        c.setFont('Helvetica-Oblique', 9)
        c.setFillColor(HexColor('#9a9aa5'))
        c.drawRightString(W - M, H - 30, f'preços de {today}')
        return H - 182
    c.setFillColor(DARK)
    c.rect(0, H - 34, W, 34, stroke=0, fill=1)
    c.setFillColor(white)
    c.setFont('Helvetica-Bold', 12)
    c.drawString(M, H - 22, 'Catálogo Reis 3D')
    c.setFont('Helvetica', 10)
    c.drawRightString(W - M, H - 22, f'atualizado em {today}')
    return H - 50


def footer(c: canvas.Canvas, page: int):
    c.setFillColor(LIGHT)
    c.rect(0, 0, W, 30, stroke=0, fill=1)
    c.setFillColor(GREY)
    c.setFont('Helvetica', 9)
    c.drawString(M, 11, f'reis3d.com.br  ·  WhatsApp {WHATSAPP}  ·  Instagram {INSTAGRAM}')
    c.linkURL(SITE, (M, 5, M + 70, 22), relative=0)
    c.drawRightString(W - M, 11, f'página {page}')


def card(c: canvas.Canvas, x: float, top: float, w: float, p: dict, photo):
    img_h = w * RATIO
    c.setFillColor(LIGHT)
    c.roundRect(x, top - img_h - TEXT_H, w, img_h + TEXT_H, 8, stroke=0, fill=1)
    if photo is not None:
        iw, ih = photo.getSize()
        s = min(w / iw, img_h / ih)
        dw, dh = iw * s, ih * s
        c.drawImage(photo, x + (w - dw) / 2, top - img_h + (img_h - dh) / 2, dw, dh)
    else:
        c.setFillColor(GREY)
        c.setFont('Helvetica', 10)
        c.drawCentredString(x + w / 2, top - img_h / 2, 'foto em breve')
    url = f"{WHATSAPP_LINK}?text=" + urllib.parse.quote(f"Olá! Quero o produto: {p['name']}")
    c.linkURL(url, (x, top - img_h, x + w, top), relative=0)
    y = top - img_h - 14
    c.setFillColor(DARK)
    c.setFont('Helvetica-Bold', 9.5)
    for line in simpleSplit(p['name'], 'Helvetica-Bold', 9.5, w - 14)[:2]:
        c.drawString(x + 7, y, line)
        y -= 11.5
    y = top - img_h - 50
    c.setFillColor(ORANGE)
    c.setFont('Helvetica-Bold', 14)
    c.drawString(x + 7, y, brl(p['price']))
    c.setFont('Helvetica', 7.5)
    c.setFillColor(GREEN if p['available'] else BLUE)
    c.drawRightString(x + w - 7, y + 1, 'Pronta entrega' if p['available'] else 'Sob encomenda')
    by = top - img_h - TEXT_H + 6
    c.setFillColor(ORANGE)
    c.roundRect(x + 7, by, w - 14, 15, 7.5, stroke=0, fill=1)
    c.setFillColor(white)
    c.setFont('Helvetica-Bold', 8.5)
    c.drawCentredString(x + w / 2, by + 4.5, 'Pedir pelo WhatsApp  ›')
    c.linkURL(url, (x + 7, by, x + w - 7, by + 15), relative=0)


def build(out_path: str):
    products = load_products()
    if not products:
        raise SystemExit('Nenhum produto publicado: catálogo não gerado.')
    today = datetime.now(timezone(timedelta(hours=-3))).strftime('%d/%m/%Y')
    c = canvas.Canvas(out_path, pagesize=(W, H))
    c.setTitle('Catálogo Reis 3D')
    c.setAuthor('Reis Impressão 3D')
    c.setSubject(f'Produtos e preços atualizados em {today}')

    gap = 10
    col_w = (W - 2 * M - gap * (COLS - 1)) / COLS
    card_h = col_w * RATIO + TEXT_H
    page = 1
    y = header(c, True, today)

    def new_page():
        nonlocal page, y
        footer(c, page)
        c.showPage()
        page += 1
        y = header(c, False, today)

    # agrupa por categoria (já vem ordenado)
    groups: list[tuple[str, list]] = []
    for p in products:
        cat = (p.get('category') or {}).get('name') or 'Outros'
        if not groups or groups[-1][0] != cat:
            groups.append((cat, []))
        groups[-1][1].append(p)
    for cat, items in groups:
        for i in range(0, len(items), COLS):
            row = items[i:i + COLS]
            need = card_h + (28 if i == 0 else 0)
            if y - need < 40:
                new_page()
            if i == 0:
                c.setFillColor(ORANGE)
                c.rect(M, y - 16, 4, 16, stroke=0, fill=1)
                c.setFillColor(DARK)
                c.setFont('Helvetica-Bold', 15)
                c.drawString(M + 10, y - 13, cat)
                y -= 28
            for j, p in enumerate(row):
                card(c, M + j * (col_w + gap), y, col_w, p, get_photo(p['image_path']) if p.get('image_path') else None)
            y -= card_h + gap
        y -= 6
    footer(c, page)
    c.save()
    print(f'{out_path}: {len(products)} produtos, {page} páginas, {os.path.getsize(out_path) // 1024} KB')


if __name__ == '__main__':
    build(sys.argv[1] if len(sys.argv) > 1 else 'catalogo.pdf')
