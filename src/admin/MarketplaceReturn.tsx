import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { mktCall } from '../lib/marketplaces'

// Volta da autorização na plataforma: troca o código pelo acesso e mostra o resultado.
export default function MarketplaceReturn() {
  const [params] = useSearchParams()
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const ran = useRef(false)
  useEffect(() => {
    if (ran.current) return
    ran.current = true
    const code = params.get('code') ?? ''
    const state = params.get('state') ?? ''
    const shop_id = params.get('shop_id') ?? undefined
    if (!code) { setMsg({ ok: false, text: params.get('error_description') || params.get('error') || 'A plataforma não devolveu a autorização.' }); return }
    mktCall<{ name: string; seller?: string }>('connect', { code, state, shop_id })
      .then(r => setMsg({ ok: true, text: `${r.name} conectado${r.seller ? ` (${r.seller})` : ''}. Já dá para buscar os pedidos.` }))
      .catch(e => setMsg({ ok: false, text: (e as Error).message }))
  }, [params])
  return (
    <section>
      <div className="page-head"><h1>Conectar marketplace</h1></div>
      {!msg && <p className="muted">Conectando...</p>}
      {msg && <div className={msg.ok ? 'panel' : 'alert error'}>{msg.text}</div>}
      {msg && <p><Link className="btn btn-outline" to="/gestor/marketplaces">Voltar para Marketplaces</Link></p>}
    </section>
  )
}
