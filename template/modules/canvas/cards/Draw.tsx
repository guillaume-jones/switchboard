import { useState } from 'react'
import { run, useQuery, type CardProps } from 'switchboard'
import { Icon } from 'base/lib/icons'
import { useMobile } from 'base/lib/theme'

/** Starts drawing and talking over a window for this chat, or stops it. */
export default function Draw({ session }: CardProps<{ session: string }>) {
  const mobile = useMobile()
  const active = !!useQuery('canvas_active', { session })?.length
  const last = useQuery<{ state: string; summary: string | null }>('canvas_last', { session })?.[0]
  const [error, setError] = useState<string>()
  if (mobile) return null
  const toggle = () => {
    setError(undefined)
    run('canvas.toggle', { session }).catch((e: Error) => setError(e.message))
  }
  const failure = error ?? (!active && last?.state === 'failure' ? last.summary : undefined)
  const label = active ? 'Stop drawing (⌥⌘Space)' : (failure ?? 'Draw and talk over a window (⌥⌘Space)')
  return (
    <button
      className="ghost icon small"
      title={label}
      aria-label={label}
      aria-pressed={active}
      style={active || failure ? { color: 'var(--bad)' } : undefined}
      onClick={toggle}
    >
      <Icon name={active ? 'square-fill' : 'paintbrush'} size={14} />
    </button>
  )
}
