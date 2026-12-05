import { mutate, useQuery, type CardProps } from 'switchboard'
import { Icon } from 'base/lib/icons'
import { resolvePath } from 'base/lib/markdown'

export default function ProjectFilesHeader({ project }: CardProps<{ project: number }>) {
  const item = useQuery<{ folder: string | null; scratch: string | null }>('workstreams_items', { id: project })?.[0]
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
        style={{ flex: 1, minWidth: 0, textOverflow: 'ellipsis' }}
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
      <button
        className="ghost icon"
        title="New file or folder"
        aria-label="New file or folder"
        onClick={e => {
          const box = e.currentTarget.getBoundingClientRect()
          e.currentTarget
            .closest('.tile')
            ?.querySelector('.file-tree')
            ?.dispatchEvent(new CustomEvent('files-menu', { detail: { x: box.left, y: box.bottom + 4 } }))
        }}
      >
        <Icon name="plus" />
      </button>
    </div>
  )
}
