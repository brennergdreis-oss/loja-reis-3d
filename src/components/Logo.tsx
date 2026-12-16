export function Logo({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <defs>
        <linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ff8a1f" /><stop offset="1" stopColor="#ff4d00" />
        </linearGradient>
      </defs>
      <path d="M24 3 43 14v20L24 45 5 34V14z" fill="url(#lg)" />
      <path d="M24 3v21m0 0 19-10M24 24 5 14m19 10v21" stroke="#0b1220" strokeOpacity=".35" strokeWidth="2" fill="none" />
      <text x="24" y="31" textAnchor="middle" fontFamily="Inter, system-ui, sans-serif" fontWeight="800" fontSize="17" fill="#fff">R</text>
    </svg>
  )
}
