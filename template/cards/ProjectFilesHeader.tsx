import { mutate, run, useQuery, type CardProps } from 'switchboard'
import { Icon } from './lib/icons'
import { resolvePath } from './lib/markdown'
import { useMobile } from './lib/theme'

export default function ProjectFilesHeader({ project }: CardProps<{ project: number }>) {
  const item = useQuery<{ folder: string | null; scratch: string | null }>('workstreams_items', { id: project })?.[0]
  const mobile = useMobile()
  const scratch = item?.scratch
  if (!scratch) return null
  const base =
    item.folder && (/^[~/]/.test(item.folder) ? item.folder : `~/Documents/${item.folder}`).replace(/\/$/, '')
  const shown = base && scratch.startsWith(`${base}/`) ? scratch.slice(base.length + 1) : scratch
  return (
    <div style={{ display: 'flex', flex: 1, gap: 4, alignItems: 'center', minWidth: 0 }}>
      <input
        key={shown}
        defaultValue={shown}
        aria-label="Scratch folder"
        title={`Scratch folder: ${scratch}${base ? ` (relative to ${base} unless it starts with / or ~)` : ''}`}
        className="inline-edit ellipsis"
        style={{ flex: 1, minWidth: 0, color: 'var(--muted)', fontSize: 12 }}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            e.currentTarget.value = shown
            e.currentTarget.blur()
          }
        }}
        onBlur={e => {
          const typed = e.currentTarget.value.trim()
          const value =
            typed && base && !/^[~/]/.test(typed) ? resolvePath(`./${typed.replace(/^\.\//, '')}`, base) : typed
          if (value !== scratch)
            mutate('workstreams.update', { id: project, field: 'scratch', value }).catch(console.error)
        }}
      />
      {!mobile && (
        <button
          className="ghost icon"
          title="Open in Finder"
          aria-label="Open in Finder"
          onClick={() => run('sessions.reveal', { path: scratch }).catch(console.error)}
        >
          <Icon name="file-directory" />
        </button>
      )}
    </div>
  )
}
