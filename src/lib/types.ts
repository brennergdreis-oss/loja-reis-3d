export interface Category { id: string; name: string; slug: string; sort_order: number }
export interface Product {
  id: string; name: string; slug: string; description: string | null; price: number
  category_id: string | null; available: boolean; published: boolean
  makerworld_url: string | null; image_path: string | null; created_at: string; updated_at: string
  /** escolha do cliente (ex.: "Clube"); vazio = produto sem escolha */
  option_label?: string | null; option_values?: string[] | null; option_images?: Record<string, string> | null
  real_photos?: { path: string; option?: string | null }[] | null
  /** segunda escolha, feita depois da primeira (ex.: "Cor da faixa"); vazio = não tem */
  option2_label?: string | null; option2_values?: string[] | null
  /** versão com outro preço (ex.: "Completo"): aponta para o produto principal; version_label é o nome no botão */
  version_of?: string | null; version_label?: string | null
  /** campo de observação para o cliente (ex.: "Nome para personalizar"); null = não pede */
  note_label?: string | null
  /** peça embalada, para o frete (opcionais) */
  ship_weight_g?: number | null; ship_length_cm?: number | null; ship_width_cm?: number | null; ship_height_cm?: number | null
}
export interface StoreSettings {
  id: number; store_name: string; company_name: string; whatsapp: string; instagram: string; tagline: string | null; email?: string | null; show_instagram?: boolean; meta_pixel_id?: string | null
}
export interface BusinessSettings {
  id: number; pix_key: string | null; pix_holder: string; pix_bank: string; pix_city: string
  filament_price_kg: number; energy_price_kwh: number; printer_power_w: number
  printer_price: number; printer_life_hours: number; default_margin_pct: number
}

export interface Customer {
  id: string; name: string; phone: string | null; whatsapp: string | null; address: string | null; notes: string | null
  created_at: string
}
export interface CustomerV extends Customer { orders_count: number; orders_total: number; paid_total: number; balance: number }

export type OrderStatus = 'aguardando' | 'em_producao' | 'concluido' | 'aguardando_pagamento' | 'pago'
export type DeliveryMethod = 'retira_local' | 'correios_sedex' | 'entrega' | 'plataforma'
export type DeliveryStatus = 'pendente' | 'a_caminho' | 'entregue' | 'retira_local' | 'correios_sedex'

export interface OrderItem {
  id?: string; product_id: string | null; name: string; description: string | null; quantity: number; unit_price: number; position?: number
}
export interface OrderV {
  id: string; number: number; customer_id: string; quote_id: string | null; status: OrderStatus
  delivery_method: DeliveryMethod; delivery_status: DeliveryStatus; delivery_info: string | null
  discount: number; shipping: number; due_date: string | null; notes: string | null; created_at: string; updated_at: string
  customer_name: string; customer_whatsapp: string | null; items_total: number; total: number; paid: number; balance: number
}
export interface Payment {
  id: string; order_id: string; amount: number; kind: 'entrada' | 'parcial' | 'final'
  method: 'pix' | 'dinheiro' | 'cartao' | 'transferencia' | 'outro'; paid_on: string; notes: string | null; created_at: string
}
export interface OrderEvent { id: number; order_id: string; kind: 'status' | 'entrega'; from_value: string | null; to_value: string; note: string | null; created_at: string }
export interface CashEntry {
  id: string; direction: 'entrada' | 'saida'; category: string; amount: number; occurred_on: string
  description: string | null; payment_id: string | null; supplier_id: string | null; created_at: string
}

export type QuoteStatus = 'aberto' | 'aprovado' | 'recusado' | 'convertido'
export interface QuoteV {
  id: string; number: number; customer_id: string; status: QuoteStatus; lead_time: string | null; valid_until: string | null
  discount: number; shipping: number; notes: string | null; created_at: string; customer_name: string; customer_whatsapp: string | null; total: number
}
export interface Supplier {
  id: string; name: string; kind: 'filamentos' | 'pecas' | 'equipamentos' | 'embalagens' | 'diversos'
  contact: string | null; phone: string | null; website: string | null; notes: string | null
}
export interface SupplierPrice { id: string; supplier_id: string; item: string; unit: string; price: number; quoted_on: string; notes: string | null }
export interface PricingCalc {
  id: string; title: string; product_id: string | null; filament_g: number; filament_price_kg: number; print_hours: number
  printer_power_w: number; energy_price_kwh: number; printer_price: number; printer_life_hours: number; extra_costs: number
  margin_pct: number; material_cost: number; energy_cost: number; depreciation_cost: number; total_cost: number
  suggested_price: number; profit: number; notes: string | null; created_at: string
}

export interface Filament {
  id: string; brand: string; material: string; color: string; spool_g: number; min_g: number
  active: boolean; notes: string | null; created_at: string
}
export interface FilamentV extends Filament { stock_g: number; spools: number; used_30d_g: number; low: boolean; sealed: number; open_g: number }
export interface FilamentMove {
  id: string; filament_id: string; kind: 'compra' | 'consumo' | 'ajuste'; grams: number; order_id: string | null
  auto: boolean; cost: number | null; supplier_id: string | null; cash_entry_id: string | null
  occurred_on: string; notes: string | null; created_at: string
}
export interface ProductFilament { product_id: string; filament_id: string; grams: number }

export interface PrinterSettings {
  id: number; stock_source: 'pedidos' | 'impressoras'; count_from: string | null; bambu_email: string | null
  bambu_connected_at: string | null; last_sync_at: string | null; last_error: string | null
  slicer_key_hash: string | null; slicer_last_seen: string | null
}
export interface PrintJob {
  id: string; source: string; printer_id: string | null; printer_name: string | null; title: string | null
  status: 'imprimindo' | 'concluida' | 'falhou' | 'outro' | 'a_confirmar'; started_at: string | null; ended_at: string | null
  planned_g: number; used_g: number; cost_seconds: number | null; cover: string | null; ignored: boolean
  file_name: string | null; possible_duplicate: boolean
}
export interface PrintJobLine { id: string; job_id: string; slot: number; material: string; color_hex: string; grams: number; filament_id: string | null }

export interface ProductPart { id: string; product_id: string; position: number; name: string; filament_id: string | null }
export type PartStatus = 'pendente' | 'imprimindo' | 'pronta'
export interface OrderPart {
  id: string; order_id: string; auto: boolean; item_key: string; product_id: string | null; part_id: string | null
  item_name: string; name: string; filament_id: string | null; position: number; quantity: number; done_qty: number
  status: PartStatus; printer_name: string | null; print_job_id: string | null; job_qty: number | null
  started_at: string | null; finished_at: string | null; notes: string | null; updated_at: string
}
export interface OrderPartsProgress { order_id: string; parts: number; ready: number; printing: number; multipart: boolean }

export interface OrderPrintCost {
  id: string; order_id: string; order_part_id: string | null; print_job_id: string; qty: number | null; label: string | null
  title: string | null; printer_name: string | null; status: 'concluida' | 'falhou'; ended_at: string | null; missing_price: boolean
  share: number; grams: number; hours: number; filament_cost: number; machine_cost: number; cost: number
}
export interface OrderProfit {
  order_id: string; number: number; status: OrderStatus; created_at: string; customer_name: string; total: number
  fee: number; tax: number; prints: number; failed_prints: number; grams: number; failed_grams: number; hours: number
  filament_cost: number; machine_cost: number; failed_cost: number; real_cost: number; missing_price: boolean
  estimated_cost: number | null; items_without_cost: number; real_profit: number | null; estimated_profit: number | null
}
export interface WeeklyReport {
  start: string; end: string
  sales: { orders: number; total: number; items: number; prev_orders: number; prev_total: number; received: number
    fees: number; tax: number; real_orders: number; estimated_orders: number; no_cost_orders: number; cost: number; profit: number }
  orders: { id: string; number: number; customer: string; status: OrderStatus; total: number; cost: number | null; cost_kind: 'real' | 'estimado' | null; profit: number | null }[]
  top_products: { name: string; qty: number; revenue: number }[]
  filament: { prints: number; failed: number; grams: number; failed_grams: number; hours: number; cost: number; failed_cost: number
    missing_price: boolean; unlinked_prints: number; by_filament: { name: string; grams: number; failed_grams: number }[]; bought_g: number; bought_cost: number }
  receivables: { orders: number; total: number; overdue_orders: number; overdue_total: number; customers: { id: string; name: string; orders: number; total: number }[] }
  hour_cost: number | null; default_g_cost: number | null
}
