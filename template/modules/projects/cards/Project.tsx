import { useEffect, useRef, useState } from 'react'
import { CardSlot, mutate, run, useActions, useQuery, type CardProps } from 'switchboard'
import { Actions } from './lib/actions'
import { Doc } from './lib/doc'
import { Icon } from './lib/icons'
import { ImageView } from './lib/image'
import { IMAGE, TXT } from './lib/markdown'
import { useScrollMemory } from './lib/memory'
import { Preview } from './lib/preview'
import { FolderPicker, NEW_PROJECT_CHAT, useFolderMissing } from './lib/sessions'
import { useMobile } from './lib/theme'

type Item = {
  id: number
  title: string
  description: string
  done: number
  folder: string | null
  scratch: string | null
}
type ProjectLink = {
  project: number
  ref: string
  kind: string
  label: string | null
  title: string
  status: string | null
  archived: number
  item: number
  item_title: string
  own: number
  created_at: number
}

/**
 * A project: an item in the `projects` list whose to-dos link to it (`workstreams:<id>`). A header of actions over
 * the project's own grid, `project:<id>`, seeded from `ui_defaults` while it has no tiles. Files its cards open (`open-doc`)
 * show in a preview beside the grid, its tabs kept in `sessions_previews` under `project:<id>`.
 */
export default function Project({ project, layout }: CardProps<{ project: number; layout?: 'list' }>) {
  const items = useQuery<Item>('workstreams_items', { id: project })
  const item = items?.[0]
  const folderMissing = useFolderMissing(item?.folder ?? '')
  const links = [...(useQuery<ProjectLink>('workstreams_project_links', { project }) ?? [])].sort(
    (a, b) => a.created_at - b.created_at,
  )
  const grid = `project:${project}`
  const tiles = useQuery('ui.tiles', { grid })
  const client = useMobile() ? 'mobile' : 'desktop'
  const [error, setError] = useState('')
  const fail = (e: Error) => setError(e.message)
  const [folder, setFolder] = useState('')
  useEffect(() => setFolder(item?.folder ?? ''), [item?.folder])
  const commitFolder = (next: string) => {
    if (next.trim() !== (item?.folder ?? ''))
      mutate('workstreams.update', { id: project, field: 'folder', value: next.trim() }).catch(fail)
  }
  const seeded = useRef(false)
  useEffect(() => {
    if (tiles?.length !== 0 || seeded.current) return
    seeded.current = true
    mutate('ui.reset', { grid }).catch(fail)
  }, [tiles])
  const previewQuery = useQuery<{ tab: string; opened_at: number; closed_at: number | null }>('sessions_previews', {
    session: grid,
  })
  const previewRows = previewQuery ?? []
  const previewTabs = previewRows
    .filter(r => r.closed_at == null)
    .sort((a, b) => a.opened_at - b.opened_at)
    .map(r => r.tab)
  const lastClosed = previewRows
    .filter(r => r.closed_at != null)
    .sort((a, b) => a.closed_at! - b.closed_at!)
    .at(-1)?.tab
  const previewStates = useQuery<{ active: string | null; shown: number }>('sessions_preview_state', {
    session: grid,
    client,
  })
  const previewState = previewStates?.[0]
  const openTab = (tab: string) => mutate('sessions.preview_open', { session: grid, client, tab }).catch(fail)
  const showPreview = (shown: boolean) =>
    mutate('sessions.preview_show', { session: grid, client, shown: shown ? 1 : 0 }).catch(fail)
  const previewOpen = !!previewState?.shown && previewTabs.length > 0
  const activeTab = previewTabs.includes(previewState?.active ?? '') ? previewState!.active! : previewTabs.at(-1)
  const closeTab = (tab: string) => mutate('sessions.preview_close', { session: grid, tab }).catch(fail)
  useActions({
    reopen_tab: () => lastClosed && openTab(lastClosed),
    ...(previewOpen && activeTab && { close_tab: () => closeTab(activeTab) }),
  })
  const body = useRef<HTMLDivElement>(null)
  useScrollMemory(body, grid, !!item)
  useEffect(() => {
    const element = body.current
    if (!element) return
    const onOpenDoc = (e: Event) => {
      e.preventDefault()
      openTab(`doc:${(e as CustomEvent<string>).detail}`)
    }
    element.addEventListener('open-doc', onOpenDoc)
    return () => element.removeEventListener('open-doc', onOpenDoc)
  }, [grid, client, !item])

  if (!item) return items ? <div className="empty">This project no longer exists</div> : null

  const openPrs = links.filter(l => l.kind === 'pr' && !['merged', 'closed'].includes(l.status ?? ''))
  const newChat = () => mutate('ui.open_chat', { client, session: NEW_PROJECT_CHAT + project }).catch(fail)

  const remove = async () => {
    if (!(await window.confirm(`Delete the project “${item.title}”? Its to-dos stay, unlinked.`))) return
    try {
      await mutate('ui.set_board', { client, id: 'main' })
      await mutate('ui.close_board', { id: grid })
      await mutate('workstreams.delete', { id: project })
    } catch (e) {
      fail(e as Error)
    }
  }

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="board-header">
        <div style={{ flex: '1 1 200px', minWidth: 0 }}>
          <input
            key={item.title}
            defaultValue={item.title}
            aria-label="Project title"
            title="Rename"
            className="inline-edit ellipsis"
            style={{
              display: 'block',
              width: '100%',
              fontWeight: 600,
              textDecoration: item.done ? 'line-through' : undefined,
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') {
                e.stopPropagation()
                e.currentTarget.value = item.title
                e.currentTarget.blur()
              }
            }}
            onBlur={e => {
              const title = e.currentTarget.value.trim()
              if (title && title !== item.title)
                mutate('workstreams.update', { id: project, field: 'title', value: title }).catch(fail)
              else e.currentTarget.value = item.title
            }}
          />
          <FolderPicker
            value={folder}
            onChange={setFolder}
            onPick={next => {
              setFolder(next)
              commitFolder(next)
            }}
            below
            wrapper=""
            placeholder="No folder"
            aria-label="Project folder"
            title="Folder new chats start in"
            className="inline-edit ellipsis"
            style={{
              display: 'block',
              width: '100%',
              color: folderMissing ? 'var(--bad)' : 'var(--muted)',
              fontSize: 12,
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') {
                e.stopPropagation()
                e.currentTarget.value = item.folder ?? ''
                setFolder(item.folder ?? '')
                e.currentTarget.blur()
              }
            }}
            onBlur={e => commitFolder(e.currentTarget.value)}
          />
        </div>
        <Actions
          actions={[
            client === 'desktop' &&
              (openPrs.length > 0 || !!item.folder) && {
                label: 'Open the folder and latest PRs in Zed (primary checkouts)',
                text: 'Open in Zed',
                icon: <Icon name="code-square" size={14} />,
                onClick: () => run('workstreams.open-repos', { project }).catch(fail),
              },
            (previewTabs.length > 0 || !!lastClosed) && {
              label: previewOpen ? 'Hide preview' : 'Show preview',
              text: previewOpen ? (client === 'mobile' ? 'Back to project' : 'Hide preview') : 'Open preview',
              icon: <Icon name={previewOpen ? 'sidebar-collapse' : 'sidebar-expand'} size={14} />,
              pressed: previewOpen,
              onClick: () =>
                previewOpen ? showPreview(false) : previewTabs.length ? showPreview(true) : openTab(lastClosed!),
            },
            {
              label: 'New chat with the project as context',
              text: 'New chat',
              icon: <Icon name="comment-ai" size={14} />,
              onClick: newChat,
            },
            {
              label: item.done ? 'Reopen project' : 'Mark project done',
              onClick: () => mutate('workstreams.set_done', { id: project, done: item.done ? 0 : 1 }).catch(fail),
            },
            { label: 'Delete project', onClick: remove },
          ]}
        />
      </div>
      {error && (
        <div className="error-line" onClick={() => setError('')}>
          {error}
        </div>
      )}
      <Preview
        id={grid}
        open={previewQuery && previewStates ? !!previewState?.shown : undefined}
        active={previewState?.active ?? undefined}
        onSelect={openTab}
        onClose={closeTab}
        onCollapse={() => showPreview(false)}
        overlay
        tabs={previewTabs.map(tab => {
          const path = tab.slice('doc:'.length)
          const image = IMAGE.test(path)
          return {
            key: tab,
            label: path.split('/').pop()!,
            title: path,
            icon: <Icon name={image ? 'image' : TXT.test(path) ? 'file' : 'markdown'} />,
            content: image ? (
              <ImageView key={tab} path={path} cwd={item.scratch} />
            ) : (
              <Doc key={tab} path={path} cwd={item.scratch} />
            ),
          }
        })}
      >
        <div
          ref={body}
          style={{
            flex: 1,
            minHeight: 0,
            overflow: 'auto',
            overscrollBehavior: 'contain',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div className="preview-room">
            <CardSlot component="Grid" props={{ grid, layout }} id={`${grid}/grid`} />
          </div>
        </div>
      </Preview>
    </div>
  )
}
