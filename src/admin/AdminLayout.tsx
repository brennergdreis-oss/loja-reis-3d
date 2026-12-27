import { Suspense, useEffect, useState } from 'react'
import { NavLink, Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { supabase } from '../lib/supabase'
import { Logo } from '../components/Logo'
import { printersAutoSync } from '../lib/printers'
import { notifyKick } from '../lib/whatsapp'

// Apenas módulos já implementados aparecem aqui (sem botões decorativos).
const NAV = [
  { to: '/gestor/dashboard', label: 'Dashboard' },
  { to: '/gestor/relatorio', label: 'Relatório semanal' },
  { to: '/gestor/ranking-canecas', label: 'Ranking de canecas' },
  { to: '/gestor/atendimento', label: 'Atendimento' },
  { to: '/gestor/precificacao', label: 'Precificação' },
  { to: '/gestor/produtos', label: 'Produtos' },
  { to: '/gestor/filamentos', label: 'Filamentos' },
  { to: '/gestor/impressoras', label: 'Impressoras' },
  { to: '/gestor/categorias', label: 'Categorias' },
  { to: '/gestor/pedidos', label: 'Pedidos' },
  { to: '/gestor/marketplaces', label: 'Marketplaces' },
  { to: '/gestor/producao', label: 'Produção' },
  { to: '/gestor/clientes', label: 'Clientes' },
  { to: '/gestor/orcamentos', label: 'Orçamentos' },
  { to: '/gestor/entregas', label: 'Entregas' },
  { to: '/gestor/depoimentos', label: 'Pós-venda' },
  { to: '/gestor/recebimentos', label: 'Recebimentos' },
  { to: '/gestor/caixa', label: 'Fluxo de caixa' },
  { to: '/gestor/fornecedores', label: 'Fornecedores' },
  { to: '/gestor/configuracoes', label: 'Configurações' },
  { to: '/gestor/backup', label: 'Backup' },
]

export default function AdminLayout() {
  const { session, isAdmin, loading } = useAuth()
  const [open, setOpen] = useState(false)
  const [lowFilaments, setLowFilaments] = useState(0)
  const [syncTick, setSyncTick] = useState(0)
  const [pendingPrints, setPendingPrints] = useState(0)
  const [newReviews, setNewReviews] = useState(0)
  const location = useLocation()
  // lê o histórico das impressoras em segundo plano (no máximo a cada 15 min)
  useEffect(() => {
    if (!session || !isAdmin) return
    printersAutoSync().then(ran => { if (ran) setSyncTick(t => t + 1) })
  }, [session, isAdmin, location.pathname])
  // avisos automáticos no WhatsApp: envia o que entrou na fila (a cada troca de tela e a cada minuto)
  useEffect(() => {
    if (!session || !isAdmin) return
    notifyKick()
    const t = setInterval(() => { if (document.visibilityState === 'visible') notifyKick() }, 60_000)
    return () => clearInterval(t)
  }, [session, isAdmin, location.pathname, syncTick])
  // lembrete de compra (filamentos abaixo do mínimo) e cores de impressão sem filamento (atualiza a cada troca de tela)
  useEffect(() => {
    if (!session || !isAdmin) return
    supabase.from('filaments_v').select('id', { count: 'exact', head: true }).eq('low', true)
      .then(({ count, error }) => { if (!error) setLowFilaments(count ?? 0) })
    supabase.from('reviews').select('id', { count: 'exact', head: true }).eq('status', 'pendente')
      .then(({ count, error }) => { if (!error) setNewReviews(count ?? 0) })
    supabase.from('print_job_lines').select('id, print_jobs!inner(id)', { count: 'exact', head: true })
      .is('filament_id', null).gt('grams', 0).eq('print_jobs.ignored', false).in('print_jobs.status', ['concluida', 'falhou'])
      .then(async ({ count, error }) => {
        const c = await supabase.from('print_jobs').select('id', { count: 'exact', head: true }).eq('status', 'a_confirmar')
        if (!error) setPendingPrints((count ?? 0) + (c.count ?? 0))
      })
  }, [session, isAdmin, location.pathname, syncTick])
  if (loading) return <div className="center-screen">Carregando...</div>
  if (!session || !isAdmin) return <Navigate to="/gestor/login" replace />

  return (
    <div className="admin">
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="sidebar-brand"><Logo size={32} /><strong>Gestor Reis 3D</strong></div>
        <nav onClick={() => setOpen(false)}>
          {NAV.map(n => <NavLink key={n.to} to={n.to}>{n.label}
            {n.to === '/gestor/filamentos' && lowFilaments > 0 && <span className="nav-badge" title="Filamentos para comprar">{lowFilaments}</span>}
            {n.to === '/gestor/depoimentos' && newReviews > 0 && <span className="nav-badge" title="Depoimentos para aprovar">{newReviews}</span>}
            {n.to === '/gestor/impressoras' && pendingPrints > 0 && <span className="nav-badge" title="Impressões para confirmar ou cores sem filamento escolhido">{pendingPrints}</span>}</NavLink>)}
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
          {lowFilaments > 0 && <NavLink to="/gestor/filamentos" className="nav-badge" title="Filamentos para comprar">comprar filamento: {lowFilaments}</NavLink>}
        </header>
        <div className="admin-content"><Suspense fallback={<p className="muted">Carregando...</p>}><Outlet /></Suspense></div>
      </div>
    </div>
  )
}
