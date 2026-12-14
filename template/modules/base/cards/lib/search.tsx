import type { CSSProperties, InputHTMLAttributes } from 'react'
import { Icon } from './icons'
import { useMobile } from './theme'

/** An input that shows a clear button on a phone while it has text. `style` sizes the wrapper around both. */
export function SearchInput({
  value,
  onClear,
  style,
  ...input
}: { value: string; onClear: () => void; style?: CSSProperties } & Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'style'
>) {
  const clearable = useMobile() && value !== ''
  return (
    <span className="search-input" style={style}>
      <input {...input} value={value} />
      {clearable && (
        <button
          type="button"
          className="ghost icon small search-clear"
          aria-label="Clear search"
          onMouseDown={e => e.preventDefault()}
          onClick={onClear}
        >
          <Icon name="x" />
        </button>
      )}
    </span>
  )
}
