export function Stars({ value }: { value: number }) {
  return <span className="stars" role="img" aria-label={`Nota ${value} de 5`}>{'★'.repeat(value)}<span className="stars-off">{'★'.repeat(5 - value)}</span></span>
}
