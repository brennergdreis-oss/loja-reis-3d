import { useEffect, useState } from 'react'
import { supabase } from './supabase'
import type { StoreSettings } from './types'
import { configurePixel } from './metaPixel'

const FALLBACK: StoreSettings = {
  id: 1, store_name: 'Loja Reis 3D', company_name: 'Reis Impressão 3D',
  whatsapp: '553128800363', instagram: 'reis.impressao3d', tagline: null, email: 'contato@reis3d.com.br',
}

let cache: StoreSettings | null = null

export function useStoreSettings(): StoreSettings {
  const [s, setS] = useState<StoreSettings>(cache ?? FALLBACK)
  useEffect(() => {
    if (cache) return
    supabase.from('store_settings').select('*').eq('id', 1).maybeSingle().then(({ data }) => {
      if (data) { cache = data as StoreSettings; configurePixel(cache.meta_pixel_id ?? null); setS(cache) }
    })
  }, [])
  return s
}

export function invalidateStoreSettings() { cache = null }
