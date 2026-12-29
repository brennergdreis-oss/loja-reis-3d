/** Bolinha com a cor quando o nome da opção é uma cor conhecida (ex.: "Roxa"). */
const COLORS: [RegExp, string][] = [
  [/^branc[oa]$/, '#ffffff'], [/^pret[oa]$/, '#1a1a1a'], [/^azul$/, '#1f4fd8'], [/^rox[oa]$/, '#6d28d9'], [/^marrom$/, '#6b3f23'],
  [/^vermelh[oa]$/, '#d62828'], [/^verde$/, '#1e8e3e'], [/^amarel[oa]$/, '#f6c915'], [/^laranja$/, '#f07c12'], [/^rosa$/, '#f26ca7'], [/^cinza$/, '#8a8f98'],
]
const colorOf = (name: string) => COLORS.find(([re]) => re.test(name.trim().toLowerCase()))?.[1]

/** "a" para "Cor do kimono", "o" para "Clube". */
export const article = (label: string) => /^(cor|cores|op[cç][aã]o|frase|estampa|faixa|base|pe[cç]a|letra|data)\b/i.test(label.trim()) ? 'a' : 'o'

/** Escolha obrigatória com um botão por opção: o cliente só clica, não escreve. */
export function ChoiceButtons({ title, options, value, error, onPick }: {
  title: string; options: string[]; value: string; error: boolean; onPick: (o: string) => void
}) {
  return (
    <fieldset className="choice-pick">
      <legend>{title} *</legend>
      <div className="choice-btns">
        {options.map(o => {
          const color = colorOf(o)
          return (
            <button type="button" key={o} className="choice-btn" aria-pressed={value === o} onClick={() => onPick(o)}>
              {color && <span className="choice-dot" style={{ background: color }} aria-hidden="true" />}{o}
            </button>)
        })}
      </div>
      {error && !value && <span className="field-error" role="alert">{title} para fazer o pedido.</span>}
    </fieldset>
  )
}
