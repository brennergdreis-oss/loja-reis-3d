import { imageUrl } from '../lib/supabase'
import { Logo } from './Logo'

export function ProductImage({ path, alt, className }: { path: string | null; alt: string; className?: string }) {
  const url = imageUrl(path)
  if (!url) return <div className={`img-placeholder ${className ?? ''}`}><Logo size={56} /><span>Sem foto</span></div>
  return <img className={className} src={url} alt={alt} loading="lazy" />
}
