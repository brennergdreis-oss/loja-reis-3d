import type { Filament } from './types'

/** Marcas e materiais com que a Reis 3D trabalha (dá para cadastrar outros em "Outra"/"Outro"). */
export const FILAMENT_BRANDS: Record<string, string[]> = {
  '3D Lab': ['PLA', 'PETG', 'PLA Silk', 'PLA Matte'],
  'Multifila': ['PLA', 'PETG', 'PLA Silk', 'PLA Matte'],
  'Masterprint': ['PETG'],
}
export const ALL_MATERIALS = ['PLA', 'PETG', 'PLA Silk', 'PLA Matte']

export const filamentName = (f: Pick<Filament, 'brand' | 'material' | 'color'>) => `${f.brand} · ${f.material} · ${f.color}`

const num = (v: number, digits = 2) => v.toLocaleString('pt-BR', { maximumFractionDigits: digits })

/** 1910 → "1,91 kg"; 450 → "450 g" */
export function fmtGrams(g: number | string | null | undefined): string {
  const v = Number(g ?? 0)
  return Math.abs(v) >= 1000 ? `${num(v / 1000)} kg` : `${num(v, 1)} g`
}
export const fmtSpools = (s: number | string) => {
  const v = Number(s)
  return `${num(v, 1)} ${Math.abs(v) >= 0.95 && Math.abs(v) < 1.05 ? 'carretel' : 'carretéis'}`
}
