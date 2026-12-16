import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './supabase'

interface AuthState { session: Session | null; isAdmin: boolean | null; loading: boolean; refreshAdmin: () => Promise<void> }
const Ctx = createContext<AuthState>({ session: null, isAdmin: null, loading: true, refreshAdmin: async () => {} })

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null)
  const [loading, setLoading] = useState(true)

  async function checkAdmin(s: Session | null) {
    if (!s) { setIsAdmin(null); return }
    const { data, error } = await supabase.rpc('claim_first_admin')
    setIsAdmin(!error && data === true)
  }

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      setSession(data.session); await checkAdmin(data.session); setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s)
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') checkAdmin(s)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  return <Ctx.Provider value={{ session, isAdmin, loading, refreshAdmin: () => checkAdmin(session) }}>{children}</Ctx.Provider>
}

export const useAuth = () => useContext(Ctx)
