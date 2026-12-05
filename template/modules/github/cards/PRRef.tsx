import { useQuery, type CardProps } from 'switchboard'
import { clip, PLAIN, refId, type Link } from 'base/lib/links'

/** A `pr:` ref: the PR's title and status, opening it on GitHub. */
export default function PRRef({ ref, label, context }: CardProps<{ ref: string; label?: string; context?: string }>) {
  const pr = useQuery<Link>('github_ref_details', { ref })?.[0]
  const url = refId(ref)
  const title = pr?.title ?? label ?? url
  const tone = pr?.tone ?? undefined
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      title={pr?.status ? `${title} · ${pr.status.replace('_', ' ')}` : url}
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
          {pr?.status && (
            <span className="badge" data-tone={tone}>
              {pr.status.replace('_', ' ')}
            </span>
          )}
        </>
      ) : (
        clip(label ?? title)
      )}
    </a>
  )
}
