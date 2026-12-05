import type { MouseEvent } from 'react'
import { useQuery, type CardProps } from 'switchboard'
import { clip, PLAIN, refId } from 'base/lib/links'
import { useMobile } from 'base/lib/theme'
import { openChat } from './lib/sessions'

type Details = { title: string | null; status: string | null; tone: string | null }

/** A `session:` ref: the chat's title and status, opening the chat. */
export default function SessionRef({
  ref,
  context,
  label,
}: CardProps<{ ref: string; context?: string; label?: string }>) {
  const client = useMobile() ? 'mobile' : 'desktop'
  const details = useQuery<Details>('sessions_ref_details', { ref })?.[0]
  const id = refId(ref)
  const title = details?.title || label || id
  const tone = details?.tone ?? undefined
  const open = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    openChat(client, id).catch(console.error)
  }
  if (context === 'chip')
    return (
      <a href="#" className="badge" data-tone={tone} style={PLAIN} title={title} onClick={open}>
        💬 {clip(title)}
      </a>
    )
  if (context === 'row')
    return (
      <a
        href="#"
        style={{ ...PLAIN, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}
        title={title}
        onClick={open}
      >
        <span className="ellipsis" style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>
          {title}
        </span>
        {details?.status && (
          <span className="badge" data-tone={tone}>
            {details.status.replace('_', ' ')}
          </span>
        )}
      </a>
    )
  return (
    <a href="#" style={PLAIN} title={title} onClick={open}>
      {tone && <span className="dot" data-tone={tone} />}
      {clip(title)}
    </a>
  )
}
