export interface Category { id: string; name: string; slug: string; sort_order: number }
export interface Product {
  id: string; name: string; slug: string; description: string | null; price: number
  category_id: string | null; available: boolean; published: boolean
  makerworld_url: string | null; image_path: string | null; created_at: string; updated_at: string
}
export interface StoreSettings {
  id: number; store_name: string; company_name: string; whatsapp: string; instagram: string; tagline: string | null
}
export interface BusinessSettings {
  id: number; pix_key: string | null; pix_holder: string; pix_bank: string; pix_city: string
  filament_price_kg: number; energy_price_kwh: number; printer_power_w: number
  printer_price: number; printer_life_hours: number; default_margin_pct: number
}
