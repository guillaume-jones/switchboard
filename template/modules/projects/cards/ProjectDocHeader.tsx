import { mutate, type CardProps } from 'switchboard'
import { Icon } from 'base/lib/icons'
import { sendOpenDoc } from 'base/lib/markdown'

export default function ProjectDocHeader({ project, path }: CardProps<{ project: number; path: string }>) {
  return (
    <div style={{ display: 'flex', flex: 1, justifyContent: 'flex-end' }}>
      <button
        className="ghost icon"
        title="Edit in the preview"
        aria-label="Edit in the preview"
        onClick={e => sendOpenDoc(e.currentTarget, path)}
      >
        <Icon name="pencil" />
      </button>
      <button
        className="ghost icon"
        title="Unpin from the board"
        aria-label="Unpin from the board"
        onClick={() => mutate('ui.tile_remove', { grid: `project:${project}`, id: `doc:${path}` }).catch(console.error)}
      >
        <Icon name="pin-slash" />
      </button>
    </div>
  )
}
