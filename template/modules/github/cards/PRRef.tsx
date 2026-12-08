import { type CardProps } from 'switchboard'
import { clip, PLAIN, refId, type Link } from 'base/lib/links'
import { PR_TONES } from './lib/prs'

/** A `pr:` ref: the PR's title and status, opening it on GitHub. */
export default function PRRef({ ref, label, status, context, ...details }: CardProps<Link & { context?: string }>) {
  const url = refId(ref)
  const title = details.title ?? label ?? url
  const tone = PR_TONES[status ?? ''] ?? details.tone ?? undefined
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      title={status ? `${title} · ${status.replace('_', ' ')}` : url}
      className={context === 'chip' ? 'badge' : undefined}
      data-tone={context === 'chip' ? tone : undefined}
      style={{ ...PLAIN, ...(context === 'row' && { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }) }}
      role={context === 'menu' ? 'menuitem' : undefined}
      onClick={e => e.stopPropagation()}
    >
      {context === 'menu' && tone && <span className="dot" data-tone={tone} />}
      {context === 'row' ? (
        <>
          <span className="ellipsis" style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>
            {title}
          </span>
          {status && (
            <span className="badge" data-tone={tone}>
              {status.replace('_', ' ')}
            </span>
          )}
        </>
      ) : (
        clip(label?.replace(/^[\w.-]+\//, '') ?? title)
      )}
    </a>
  )
}
