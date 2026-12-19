import { Link, Outlet, useLocation } from 'react-router-dom'
import { Logo } from '../components/Logo'
import { useStoreSettings } from '../lib/useStoreSettings'
import { formatPhone, waLink } from '../lib/format'
import { useCart } from '../lib/cart'

export default function StoreLayout() {
  const s = useStoreSettings()
  const cart = useCart()
  const onCart = useLocation().pathname === '/carrinho'
  return (
    <div className="store">
      <header className="store-header">
        <div className="container store-header-inner">
          <Link to="/" className="brand">
            <Logo />
            <span><strong>{s.store_name}</strong><small>{s.company_name}</small></span>
          </Link>
          <div className="header-actions">
            <Link to="/carrinho" className="btn cart-btn" aria-label={`Carrinho, ${cart.count} ${cart.count === 1 ? 'item' : 'itens'}`}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2 3h3l2.6 12.4a1.5 1.5 0 0 0 1.5 1.1h8.8a1.5 1.5 0 0 0 1.5-1.1L21 7H6"/></svg>
              <span className="cart-label">Carrinho</span>
              {cart.count > 0 && <span className="cart-count">{cart.count}</span>}
            </Link>
            <a className="btn btn-whats" href={waLink(s.whatsapp, `Olá! Vim pela ${s.store_name}.`)} target="_blank" rel="noopener">
              WhatsApp
            </a>
          </div>
        </div>
      </header>
      <main className="container store-main"><Outlet /></main>
      <footer className="store-footer">
        <div className="container footer-inner">
          <div>
            <strong>{s.company_name}</strong>
            <p>Peças e presentes personalizados em impressão 3D.</p>
          </div>
          <div className="footer-links">
            <a href={`https://instagram.com/${s.instagram}`} target="_blank" rel="noopener">Instagram @{s.instagram}</a>
            <a href={waLink(s.whatsapp, 'Olá!')} target="_blank" rel="noopener">WhatsApp {formatPhone(s.whatsapp)}</a>
          </div>
        </div>
      </footer>
      {!onCart && <a className="whats-fab" aria-label="Falar no WhatsApp" href={waLink(s.whatsapp, `Olá! Vim pela ${s.store_name}.`)} target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.4-.2Z"/></svg>
      </a>}
    </div>
  )
}
