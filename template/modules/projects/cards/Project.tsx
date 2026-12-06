import { useEffect, useRef, useState } from 'react'
import { CardSlot, mutate, useActions, useQuery, type CardProps } from 'switchboard'
import { Actions } from 'base/lib/actions'
import { Doc } from 'docs/lib/doc'
import { Icon } from 'base/lib/icons'
import { ImageView } from 'chat/lib/image'
import { IMAGE, TXT } from 'base/lib/markdown'
import { useScrollMemory } from 'base/lib/memory'
import { Preview } from 'base/lib/preview'
import { GridTiles } from 'base/lib/tiles'
import { FolderPicker, useFolderMissing } from 'chat/lib/sessions'
import { useMobile } from 'base/lib/theme'
import { newProjectChat, type ProjectItem, type ProjectLink } from './lib/projects'

type Item = ProjectItem & { done: number }

/**
 * A project: an item in the `projects` list whose to-dos link to it (`project:<id>`). A header of actions, after the
 * tiles modules place on grid `project-header` (given `project`), over the project's own grid, `project:<id>`. Files its cards open (`open-doc`)
 * show in a preview beside the grid, its tabs kept in `sessions_previews` under `project:<id>`.
 */
export default function Project({ project, layout }: CardProps<{ project: number; layout?: 'list' }>) {
  const items = useQuery<Item>('workstreams_items', { id: project })
  const item = items?.[0]
  const folderMissing = useFolderMissing(item?.folder ?? '')
  const links = useQuery<ProjectLink>('workstreams_project_links', { project }) ?? []
  const grid = `project:${project}`
  const client = useMobile() ? 'mobile' : 'desktop'
  const [error, setError] = useState('')
  const fail = (e: Error) => setError(e.message)
  const [folder, setFolder] = useState('')
  useEffect(() => setFolder(item?.folder ?? ''), [item?.folder])
  const commitFolder = (next: string) => {
    if (next.trim() !== (item?.folder ?? ''))
      mutate('workstreams.update', { id: project, field: 'folder', value: next.trim() }).catch(fail)
  }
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

  const newChat = () => newProjectChat(client, item, links).catch(fail)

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
        <GridTiles grid="project-header" props={{ project }} id={`${grid}/header`} />
        <Actions
          actions={[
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
            <CardSlot component="base/Grid" props={{ grid, layout }} id={`${grid}/grid`} />
          </div>
        </div>
      </Preview>
    </div>
  )
}
