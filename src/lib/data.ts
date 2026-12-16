import { supabase } from './supabase'
import type { BusinessSettings, Customer, OrderItem, OrderV, Payment, StoreSettings } from './types'
import type { PdfOrder } from './pdf'

export async function loadSettings(): Promise<{ store: StoreSettings; biz: BusinessSettings }> {
  const [s, b] = await Promise.all([
    supabase.from('store_settings').select('*').eq('id', 1).single(),
    supabase.from('business_settings').select('*').eq('id', 1).single(),
  ])
  if (s.error) throw s.error
  if (b.error) throw b.error
  return { store: s.data as StoreSettings, biz: b.data as BusinessSettings }
}

export async function loadPdfOrders(orderIds: string[]): Promise<PdfOrder[]> {
  const [o, i, p] = await Promise.all([
    supabase.from('orders_v').select('*').in('id', orderIds).order('created_at'),
    supabase.from('order_items').select('*').in('order_id', orderIds).order('position'),
    supabase.from('payments').select('*').in('order_id', orderIds).order('paid_on').order('created_at'),
  ])
  if (o.error) throw o.error
  if (i.error) throw i.error
  if (p.error) throw p.error
  return (o.data as OrderV[]).map(order => ({
    order,
    items: (i.data as (OrderItem & { order_id: string })[]).filter(x => x.order_id === order.id),
    payments: (p.data as Payment[]).filter(x => x.order_id === order.id),
  }))
}

export async function downloadOrdersPdf(title: string, customer: Customer, orderIds: string[], fileName: string) {
  const [{ buildOrdersPdf }, settings, orders] = await Promise.all([import('./pdf'), loadSettings(), loadPdfOrders(orderIds)])
  const doc = await buildOrdersPdf({ title, customer, orders, ...settings })
  doc.save(fileName)
}
