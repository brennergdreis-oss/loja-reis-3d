import { Suspense, useState } from 'react'
import { NavLink, Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { supabase } from '../lib/supabase'
import { Logo } from '../components/Logo'

// Apenas módulos já implementados aparecem aqui (sem botões decorativos).
const NAV = [
  { to: '/gestor/dashboard', label: 'Dashboard' },
  { to: '/gestor/atendimento', label: 'Atendimento' },
  { to: '/gestor/precificacao', label: 'Precificação' },
  { to: '/gestor/produtos', label: 'Produtos' },
  { to: '/gestor/categorias', label: 'Categorias' },
  { to: '/gestor/pedidos', label: 'Pedidos' },
  { to: '/gestor/clientes', label: 'Clientes' },
  { to: '/gestor/orcamentos', label: 'Orçamentos' },
  { to: '/gestor/entregas', label: 'Entregas' },
  { to: '/gestor/recebimentos', label: 'Recebimentos' },
  { to: '/gestor/caixa', label: 'Fluxo de caixa' },
  { to: '/gestor/fornecedores', label: 'Fornecedores' },
  { to: '/gestor/configuracoes', label: 'Configurações' },
  { to: '/gestor/backup', label: 'Backup' },
]

export default function AdminLayout() {
  const { session, isAdmin, loading } = useAuth()
  const [open, setOpen] = useState(false)
  if (loading) return <div className="center-screen">Carregando...</div>
  if (!session || !isAdmin) return <Navigate to="/gestor/login" replace />

  return (
    <div className="admin">
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="sidebar-brand"><Logo size={32} /><strong>Gestor Reis 3D</strong></div>
        <nav onClick={() => setOpen(false)}>
          {NAV.map(n => <NavLink key={n.to} to={n.to}>{n.label}</NavLink>)}
        </nav>
        <div className="sidebar-footer">
          <a href="/" target="_blank" rel="noopener">Ver loja ↗</a>
          <span className="muted small">{session.user.email}</span>
          <button className="btn btn-outline" onClick={() => supabase.auth.signOut()}>Sair</button>
        </div>
      </aside>
      {open && <div className="backdrop" onClick={() => setOpen(false)} />}
      <div className="admin-main">
        <header className="admin-topbar">
          <button className="menu-btn" aria-label="Abrir menu" onClick={() => setOpen(true)}>☰</button>
          <strong>Gestor Reis 3D</strong>
        </header>
        <div className="admin-content"><Suspense fallback={<p className="muted">Carregando...</p>}><Outlet /></Suspense></div>
      </div>
    </div>
  )
}
