// Catálogo em PDF da loja: https://reis3d.com.br/catalogo.pdf
// O PDF é gerado todo fim de dia pelo GitHub Actions (.github/workflows/catalogo.yml,
// scripts/catalogo/gerar_catalogo.py) e fica no branch "catalogo" do repositório (público).
const SOURCE = 'https://raw.githubusercontent.com/brennergdreis-oss/loja-reis-3d/catalogo/catalogo.pdf'

export const onRequestGet: PagesFunction = async () => {
  const r = await fetch(SOURCE, { cf: { cacheTtl: 600, cacheEverything: true } })
  if (!r.ok || !r.body) return new Response('Catálogo ainda não gerado', { status: 404 })
  return new Response(r.body, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'inline; filename="Catalogo Reis 3D.pdf"',
      'Cache-Control': 'public, max-age=600',
    },
  })
}
