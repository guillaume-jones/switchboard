import { useQuery, type CardProps } from 'switchboard'
import { Icon } from 'base/lib/icons'
import { clip, PLAIN, refId, refType, type Link } from 'base/lib/links'
import { useMobile } from 'base/lib/theme'
import { openProject } from './lib/projects'

/** A `project:` ref, opening the project's board, or a `todo:` ref, as its title. */
export default function ItemRef({ ref, label, context }: CardProps<{ ref: string; label?: string; context?: string }>) {
  const client = useMobile() ? 'mobile' : 'desktop'
  const item = useQuery<Link>('workstreams_ref_details', { ref })?.[0]
  const title = item?.title ?? label ?? ref
  const project = refType(ref) === 'project'
  const text = (
    <>
      {project && <Icon name="briefcase" />}
      {context === 'row' ? <span className="ellipsis">{title}</span> : clip(title)}
    </>
  )
  const open = (e: { preventDefault(): void; stopPropagation(): void }) => {
    e.preventDefault()
    e.stopPropagation()
    openProject(client, Number(refId(ref)), title).catch(console.error)
  }
  const className = context === 'chip' ? 'badge' : undefined
  return project ? (
    <a href="#" title={title} className={className} data-tone={item?.tone ?? undefined} style={PLAIN} onClick={open}>
      {text}
    </a>
  ) : (
    <span title={title} className={className} data-tone={item?.tone ?? undefined}>
      {text}
    </span>
  )
}
