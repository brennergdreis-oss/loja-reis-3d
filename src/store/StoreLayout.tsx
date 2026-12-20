import { useEffect } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import '@fontsource/fredoka/latin-500.css'
import '@fontsource/fredoka/latin-600.css'
import '@fontsource/fredoka/latin-700.css'
import './store.css'
import { BrandLogo } from '../components/BrandLogo'
import { useStoreSettings } from '../lib/useStoreSettings'
import { formatPhone, waLink } from '../lib/format'
import { useCart } from '../lib/cart'

const WA_PATH = 'M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.4-.2Z'
const WA_ICON = <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d={WA_PATH} /></svg>
const IG_ICON = <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor"/></svg>

export default function StoreLayout() {
  const s = useStoreSettings()
  const cart = useCart()
  const { pathname, hash } = useLocation()
  const onCart = pathname === '/carrinho'
  const hello = `Olá! Vim pela ${s.store_name}.`

  // ao trocar de página, volta ao topo (ou vai até a seção do link, ex.: /#como-funciona)
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth' })
    else window.scrollTo(0, 0)
  }, [pathname, hash])

  return (
    <div className="store">
      <div className="topbar">
        <div className="container topbar-inner">
          <span>Pague com PIX ou cartão pelo Mercado Pago</span>
          <span className="topbar-dot" aria-hidden="true">•</span>
          <span>Enviamos para todo o Brasil</span>
        </div>
      </div>
      <header className="store-header">
        <div className="container store-header-inner">
          <Link to="/" className="brand" aria-label={`${s.company_name} - início`}>
            <BrandLogo height={48} />
          </Link>
          <nav className="store-nav" aria-label="Menu da loja">
            <NavLink to="/" end>Produtos</NavLink>
            <Link to="/#como-funciona">Como funciona</Link>
            <NavLink to="/minhas-encomendas">Minhas encomendas</NavLink>
            <NavLink to="/ajuda/duvidas">Dúvidas</NavLink>
          </nav>
          <div className="header-actions">
            <a className="btn btn-whats header-whats" href={waLink(s.whatsapp, hello)} target="_blank" rel="noopener">
              {WA_ICON}<span className="whats-label">WhatsApp</span>
            </a>
            <Link to="/carrinho" className="btn cart-btn" aria-label={`Carrinho, ${cart.count} ${cart.count === 1 ? 'item' : 'itens'}`}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2 3h3l2.6 12.4a1.5 1.5 0 0 0 1.5 1.1h8.8a1.5 1.5 0 0 0 1.5-1.1L21 7H6"/></svg>
              <span className="cart-label">Carrinho</span>
              {cart.count > 0 && <span className="cart-count">{cart.count}</span>}
            </Link>
          </div>
        </div>
      </header>

      <main className="container store-main"><Outlet /></main>

      <footer className="store-footer">
        <div className="footer-layers" aria-hidden="true" />
        <div className="container footer-grid">
          <div className="footer-brand">
            <BrandLogo height={64} light />
            <p>Peças e presentes criados em impressão 3D, camada por camada, com carinho e acabamento caprichado.</p>
            <div className="footer-social">
              <a href={`https://instagram.com/${s.instagram}`} target="_blank" rel="noopener" aria-label={`Instagram @${s.instagram}`}>{IG_ICON}</a>
              <a href={waLink(s.whatsapp, 'Olá!')} target="_blank" rel="noopener" aria-label="WhatsApp">{WA_ICON}</a>
            </div>
          </div>
          <nav className="footer-col" aria-label="Loja">
            <h4>Loja</h4>
            <Link to="/">Todos os produtos</Link>
            <Link to="/carrinho">Meu carrinho</Link>
            <Link to="/minhas-encomendas">Minhas encomendas</Link>
            <a href={waLink(s.whatsapp, 'Olá! Quero fazer uma peça personalizada.')} target="_blank" rel="noopener">Peça personalizada</a>
          </nav>
          <nav className="footer-col" aria-label="Ajuda">
            <h4>Ajuda</h4>
            <Link to="/ajuda/duvidas">Dúvidas frequentes</Link>
            <Link to="/ajuda/entregas">Entregas e prazos</Link>
            <Link to="/ajuda/trocas">Trocas e devoluções</Link>
          </nav>
          <nav className="footer-col" aria-label="Políticas">
            <h4>Políticas</h4>
            <Link to="/ajuda/termos">Termos de compra</Link>
            <a href="/privacidade">Privacidade</a>
          </nav>
          <div className="footer-col footer-contact">
            <h4>Fale com a gente</h4>
            <a href={waLink(s.whatsapp, 'Olá!')} target="_blank" rel="noopener">WhatsApp {formatPhone(s.whatsapp)}</a>
            <a href={`https://instagram.com/${s.instagram}`} target="_blank" rel="noopener">@{s.instagram}</a>
            {s.email && <a href={`mailto:${s.email}`}>{s.email}</a>}
          </div>
        </div>
        <div className="container footer-bottom">
          <span>© {new Date().getFullYear()} {s.company_name}. Todos os direitos reservados.</span>
          <span>Pagamentos processados com segurança pelo Mercado Pago.</span>
        </div>
      </footer>

      {!onCart && <a className="whats-fab" aria-label="Falar no WhatsApp" href={waLink(s.whatsapp, hello)} target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor" aria-hidden="true"><path d={WA_PATH} /></svg>
      </a>}
    </div>
  )
}
