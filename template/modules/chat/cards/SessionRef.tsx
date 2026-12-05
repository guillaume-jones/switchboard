import type { MouseEvent } from 'react'
import { type CardProps } from 'switchboard'
import { clip, PLAIN, refId, type Link } from 'base/lib/links'
import { useMobile } from 'base/lib/theme'
import { openChat } from './lib/chats'

/** A `session:` ref: the chat's title and status, opening the chat. */
export default function SessionRef({
  ref,
  context,
  label,
  status,
  ...details
}: CardProps<Link & { context?: string }>) {
  const client = useMobile() ? 'mobile' : 'desktop'
  const id = refId(ref)
  const title = details.title || label || id
  const tone = details.tone ?? undefined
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
        {status && (
          <span className="badge" data-tone={tone}>
            {status.replace('_', ' ')}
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
