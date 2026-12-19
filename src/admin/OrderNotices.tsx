import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, friendlyError } from '../lib/supabase'
import { NOTICE_KIND, NOTICE_SELECT, NOTICE_STATUS, notifyKick, type WaNotice } from '../lib/whatsapp'
import { fmtDateTime } from '../lib/labels'
import { useToast } from '../components/Toast'

/** Avisos automáticos do pedido no WhatsApp (produção, pronto, saiu para entrega). */
export function OrderNotices({ orderId, reloadKey }: { orderId: string; reloadKey: string }) {
  const toast = useToast()
  const [enabled, setEnabled] = useState<boolean | null>(null)  // chave geral em Atendimento > Configurar
  const [notify, setNotify] = useState(true)
  const [marketplace, setMarketplace] = useState(false)  // pedidos do Mercado Livre/Shopee não recebem
  const [list, setList] = useState<WaNotice[]>([])

  async function load() {
    const [a, b, c] = await Promise.all([
      supabase.from('orders').select('wa_notify, marketplace_id').eq('id', orderId).single(),
      supabase.from('wa_notifications').select(NOTICE_SELECT).eq('order_id', orderId).order('created_at'),
      supabase.from('whatsapp_settings').select('notify_customers').eq('id', 1).maybeSingle(),
    ])
    if (a.error || b.error) return toast(friendlyError(a.error ?? b.error), 'error')
    const ord = a.data as { wa_notify: boolean; marketplace_id: string | null }
    setNotify(ord.wa_notify); setMarketplace(!!ord.marketplace_id)
    setList(b.data as WaNotice[])
    setEnabled(!!(c.data as { notify_customers: boolean } | null)?.notify_customers)
  }
  // a cada mudança no pedido: envia o que entrou na fila e mostra a situação
  useEffect(() => { notifyKick().then(load) }, [orderId, reloadKey])

  async function toggle(v: boolean) {
    const { error } = await supabase.from('orders').update({ wa_notify: v }).eq('id', orderId)
    if (error) return toast(friendlyError(error), 'error')
    setNotify(v); toast(v ? 'O cliente vai receber os avisos deste pedido.' : 'Avisos automáticos desligados para este pedido.')
  }
  async function retry(n: WaNotice) {
    const { error } = await supabase.rpc('wa_notify_retry', { p_id: n.id })
    if (error) return toast(friendlyError(error), 'error')
    await notifyKick(); load()
  }

  if (enabled === null || marketplace) return null
  return (
    <div className="panel">
      <h3>Avisos no WhatsApp</h3>
      {!enabled
        ? <p className="muted small">Avisos automáticos desligados. Ligue em <Link to="/gestor/atendimento/configurar">Atendimento &gt; Configurar</Link> para o cliente receber mensagem quando o pedido entrar em produção, ficar pronto e sair para entrega.</p>
        : <label className="check"><input type="checkbox" checked={notify} onChange={e => toggle(e.target.checked)} /> Avisar este cliente quando o pedido entrar em produção, ficar pronto e sair para entrega</label>}
      {list.length > 0 && <ul className="timeline" style={{ marginTop: 8 }}>
        {list.map(n => <li key={n.id}>
          <span className="muted small">{fmtDateTime(n.sent_at ?? n.created_at)}</span> {NOTICE_KIND[n.kind]}: <span className={`status ${NOTICE_STATUS[n.status].cls}`}>{NOTICE_STATUS[n.status].label}</span>
          {n.error && <span className="muted small"> {n.error}</span>}
          {(n.status === 'falhou') && <> <button className="link" onClick={() => retry(n)}>Tentar de novo</button></>}
        </li>)}
      </ul>}
    </div>
  )
}
