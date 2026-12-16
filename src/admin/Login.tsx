import { useState, type FormEvent } from 'react'
import { Navigate } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { Logo } from '../components/Logo'

export default function Login() {
  const { session, isAdmin, loading } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!loading && session && isAdmin) return <Navigate to="/gestor" replace />

  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(null)
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (error) setError(friendlyError(error))
  }

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand"><Logo size={48} /><h1>Gestor Reis 3D</h1></div>
        {session && isAdmin === false && (
          <div className="alert error">Este usuário não tem acesso de administrador.
            <button type="button" className="link" onClick={() => supabase.auth.signOut()}>Sair</button></div>
        )}
        <label>E-mail<input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
        <label>Senha<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>
        {error && <div className="alert error">{error}</div>}
        <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Entrando...' : 'Entrar'}</button>
        <a href="/" className="muted center">← Ir para a loja</a>
      </form>
    </div>
  )
}
