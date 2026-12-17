import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

interface Post { id: string; caption: string | null; media_type: string; media_url: string | null; thumbnail_url: string | null; permalink: string }

export default function InstagramStrip({ handle }: { handle: string }) {
  const [posts, setPosts] = useState<Post[]>([])
  const [broken, setBroken] = useState<Set<string>>(new Set())
  useEffect(() => {
    supabase.from('instagram_posts').select('*').order('posted_at', { ascending: false }).limit(8)
      .then(({ data }) => setPosts(((data ?? []) as Post[]).filter(p => p.permalink.startsWith('https://'))))
  }, [])
  const shown = posts.filter(p => !broken.has(p.id) && (p.media_type === 'VIDEO' ? p.thumbnail_url : p.media_url)).slice(0, 6)
  if (!shown.length) return null
  return (
    <section className="ig-strip">
      <div className="ig-head">
        <h2>No Instagram</h2>
        <a className="btn btn-outline" href={`https://instagram.com/${handle}`} target="_blank" rel="noopener">Seguir @{handle}</a>
      </div>
      <div className="ig-grid">
        {shown.map(p => {
          const src = p.media_type === 'VIDEO' ? p.thumbnail_url! : p.media_url!
          return (
            <a key={p.id} href={p.permalink} target="_blank" rel="noopener" className="ig-item" title={p.caption ?? ''}>
              <img src={src.startsWith('https://') ? src : ''} alt={p.caption?.slice(0, 80) ?? 'Post do Instagram'} loading="lazy"
                onError={() => setBroken(b => new Set(b).add(p.id))} />
              {p.media_type === 'VIDEO' && <span className="ig-play">▶</span>}
            </a>)
        })}
      </div>
    </section>
  )
}
