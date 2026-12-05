import { useState } from 'react'
import { mutate, Ref, useQuery, type CardProps } from 'switchboard'
import { Disclosure } from 'base/lib/disclosure'
import { Icon } from 'base/lib/icons'
import { byType, LinkPicker, useRefTypes, type Link } from 'base/lib/links'

type ProjectLink = Link & { title: string; item: number; item_title: string; own: number; created_at: number }

const ROW = { display: 'flex', alignItems: 'center', gap: 6, padding: '5px 12px', minWidth: 0 } as const
const SUB = {
  color: 'var(--muted)',
  fontSize: 12,
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  overflowWrap: 'anywhere',
} as const

/** Everything linked to a project or its to-dos, by type (grouped types under their own heading, the rest as Links), newest first; links of the project itself can be removed. */
export default function ProjectLinks({ project }: CardProps<{ project: number }>) {
  const rows = useQuery<ProjectLink>('workstreams_project_links', { project })
  const item = useQuery<{ title: string; description: string }>('workstreams_items', { id: project })?.[0]
  const types = useRefTypes()
  const [showInactive, setShowInactive] = useState(false)
  const [error, setError] = useState('')
  const fail = (e: Error) => setError(e.message)
  const links = rows ?? []
  const sections = byType(links, types).reduce<{ label: string; links: ProjectLink[] }[]>(
    (all, { type, label, links }) => {
      const shared = all.find(s => s.label === 'Links')
      if (type?.grouped) all.push({ label, links })
      else if (shared) shared.links.push(...links)
      else all.push({ label: 'Links', links })
      return all
    },
    [],
  )

  const row = (l: ProjectLink) => (
    <div key={l.ref} style={ROW}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <Ref ref={l.ref} label={l.label ?? l.title} context="row" />
        {!l.own && <div style={SUB}>via {l.item_title}</div>}
      </div>
      {!!l.own && (
        <button
          className="ghost icon small"
          title="Unlink"
          aria-label="Unlink"
          onClick={() => mutate('workstreams.link_remove', { item: project, ref: l.ref }).catch(fail)}
        >
          <Icon name="x" />
        </button>
      )}
    </div>
  )

  return (
    <div className="project-links" style={{ paddingBottom: 8 }}>
      <div style={{ padding: '8px 10px' }}>
        <LinkPicker
          context={`${item?.title ?? ''} ${item?.description ?? ''}`}
          linked={(rows ?? []).map(l => l.ref)}
          onPick={l => mutate('workstreams.link_add', { item: project, ref: l.ref, label: l.label ?? '' }).catch(fail)}
        />
      </div>
      {error && (
        <div style={{ padding: '0 10px 6px', color: 'var(--bad)' }} onClick={() => setError('')}>
          {error}
        </div>
      )}
      {rows && links.length === 0 && <div className="empty idle">Nothing linked yet</div>}
      {sections.map(({ label, links }) => {
        const sorted = [...links].sort((a, b) => b.created_at - a.created_at)
        const inactive = sorted.filter(l => l.tone === 'muted')
        return (
          <div key={label}>
            <div className="todo-section heading">{label}</div>
            {sorted.filter(l => !inactive.includes(l)).map(row)}
            {inactive.length > 0 && (
              <Disclosure
                label="Inactive"
                count={inactive.length}
                open={showInactive}
                onToggle={() => setShowInactive(!showInactive)}
              >
                {inactive.map(row)}
              </Disclosure>
            )}
          </div>
        )
      })}
    </div>
  )
}
