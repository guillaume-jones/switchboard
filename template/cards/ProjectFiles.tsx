import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { mutate, run, useQuery, type CardProps } from 'switchboard'
import { useDocWatch } from './lib/doc-path'
import { Icon, type IconName } from './lib/icons'
import { DOC, IMAGE, sendOpenDoc } from './lib/markdown'
import { useMobile } from './lib/theme'

type Node = { name: string; path: string; children?: Node[] }

const FILE_ICONS: [RegExp, IconName, string?][] = [
  [/\.(md|markdown)$/i, 'markdown', '#65c1ff'],
  [IMAGE, 'image'],
  [/\.(svg|mp4|mov|webm|mp3|wav|pdf)$/i, 'file-media'],
  [/\.(csv|tsv|xlsx?)$/i, 'table'],
  [/\.(sql|db|sqlite)$/i, 'database', '#ffba0a'],
  [/\.(sh|zsh|bash)$/i, 'terminal', '#ff3535'],
  [/\.(log|out)$/i, 'log'],
  [/\.(diff|patch)$/i, 'file-diff', '#39ff46'],
  [/\.(zip|tar|gz|tgz|bz2|7z)$/i, 'file-zip', '#ca6d51'],
  [/\.json$/i, 'gear', '#ffa347'],
  [/\.toml$/i, 'gear', '#ff8c00'],
  [/\.(ya?ml|ini|env|cfg|conf)$/i, 'gear', '#39ff57'],
  [/\.py$/i, 'file-code', '#0088ff'],
  [/\.[jt]sx$/i, 'file-code', '#00a6ff'],
  [/\.ts$/i, 'file-code', '#00b3ff'],
  [/\.m?js$/i, 'file-code', '#ffee00'],
  [/\.html?$/i, 'file-code', '#dd7d51'],
  [/\.css$/i, 'file-code', '#ad65ff'],
  [/\.go$/i, 'file-code', '#06bdff'],
  [/\.rs$/i, 'file-code', '#ff5e00'],
  [/\.rb$/i, 'file-code', '#ff0022'],
  [/\.java$/i, 'file-code', '#ff4c4f'],
  [/\.kt$/i, 'file-code', '#b879ff'],
  [/\.php$/i, 'file-code', '#7da6ff'],
  [/\.[ch]$/i, 'file-code', '#92b3ff'],
  [/\.cpp$/i, 'file-code', '#5892ff'],
  [/\.swift$/i, 'file-code', '#ff5100'],
]

/**
 * The project's scratch folder (`<folder>/temp/<title>`) as a tree, kept current by a `docs.watch` run. Files open in the
 * project's preview, or in their default app when they have none, and can be renamed or moved to the Trash; documents can be pinned to the board as `ProjectDoc` tiles.
 */
export default function ProjectFiles({ project }: CardProps<{ project: number }>) {
  const item = useQuery<{ title: string; folder: string | null; scratch: string | null }>('workstreams_items', {
    id: project,
  })?.[0]
  const scratch = item?.scratch ?? ''
  const tree = useQuery<{ entries: string; links: string; truncated: number; error: string | null }>('docs_trees', {
    path: scratch,
  })?.[0]
  const grid = `project:${project}`
  const pinned = new Set((useQuery<{ id: string }>('ui.tiles', { grid }) ?? []).map(t => t.id))
  const [expanded, setExpanded] = useState(new Set<string>())
  const [error, setError] = useState('')
  const [renaming, setRenaming] = useState('')
  const [deleting, setDeleting] = useState('')
  const [lastRun, setLastRun] = useState('')
  const runFailure = useQuery<{ state: string; summary: string | null }>('core_runs', { id: lastRun })?.find(
    r => r.state === 'failure',
  )
  const mobile = useMobile()
  const fail = (e: Error) => setError(e.message)
  useDocWatch(scratch)
  const nodes = useMemo(() => {
    const root: Node = { name: '', path: '', children: [] }
    const folders = new Map([['', root]])
    for (const entry of JSON.parse(tree?.entries ?? '[]') as string[]) {
      const folder = entry.endsWith('/')
      const path = folder ? entry.slice(0, -1) : entry
      const at = path.lastIndexOf('/')
      const node: Node = { name: path.slice(at + 1), path, children: folder ? [] : undefined }
      folders.get(path.slice(0, Math.max(at, 0)))?.children!.push(node)
      if (folder) folders.set(path, node)
    }
    return root.children!
  }, [tree?.entries])
  const links = useMemo(() => new Set(JSON.parse(tree?.links ?? '[]') as string[]), [tree?.links])

  if (!item) return null
  const shownError = error || (runFailure && (runFailure.summary || 'Failed'))
  if (!scratch)
    return (
      <div style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
        {shownError && <div style={{ color: 'var(--bad)' }}>{shownError}</div>}
        {item.folder ? (
          <button
            title={`Create ${item.folder}/temp/… for plans, notes and agents' temporary files`}
            onClick={() => run('workstreams.scratch-create', { project }).then(setLastRun, fail)}
          >
            Create scratch folder
          </button>
        ) : (
          <div className="empty">Set the project's folder to create a scratch folder in it</div>
        )}
      </div>
    )

  const open = (target: HTMLElement, path: string) => {
    const full = `${scratch}/${path}`
    if ((DOC.test(path) || IMAGE.test(path)) && sendOpenDoc(target, full)) return
    if (!mobile) run('sessions.reveal', { path: full }).catch(fail)
  }
  const togglePin = (node: Node) => {
    const path = `${scratch}/${node.path}`
    const id = `doc:${path}`
    ;(pinned.has(id)
      ? mutate('ui.tile_remove', { grid, id })
      : mutate('ui.tile_add', {
          grid,
          id,
          component: 'ProjectDoc',
          props: JSON.stringify({ project, path, title: node.name }),
        })
    ).catch(fail)
  }
  const act = (command: string, args: Record<string, string>) => {
    setError('')
    run(command, args).then(setLastRun, fail)
  }
  const rename = (node: Node, name: string) => {
    setRenaming('')
    if (name.trim() && name !== node.name) act('docs.rename', { path: `${scratch}/${node.path}`, name })
  }
  const rows = (nodes: Node[]): ReactNode =>
    nodes.map(node => {
      const isOpen = expanded.has(node.path)
      const pin = pinned.has(`doc:${scratch}/${node.path}`)
      const [, fileIcon = 'file', color] = FILE_ICONS.find(([pattern]) => pattern.test(node.name)) ?? []
      return (
        <div key={node.path}>
          <div className="file-row">
            {renaming === node.path ? (
              <input
                className="file-rename"
                aria-label={`Rename ${node.name}`}
                defaultValue={node.name}
                autoFocus
                onFocus={e =>
                  e.currentTarget.setSelectionRange(
                    0,
                    node.name.lastIndexOf('.') > 0 && !node.children ? node.name.lastIndexOf('.') : node.name.length,
                  )
                }
                onKeyDown={e => {
                  if (e.key === 'Escape') e.currentTarget.value = node.name
                  if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
                }}
                onBlur={e => rename(node, e.currentTarget.value)}
              />
            ) : (
              <button
                className="ghost"
                title={node.path}
                data-folder={node.children ? '' : undefined}
                style={{ '--icon': color } as CSSProperties}
                onClick={e =>
                  node.children
                    ? setExpanded(current => {
                        const next = new Set(current)
                        if (!next.delete(node.path)) next.add(node.path)
                        return next
                      })
                    : open(e.currentTarget, node.path)
                }
              >
                <Icon name={node.children ? (isOpen ? 'file-directory-open-fill' : 'file-directory-fill') : fileIcon} />
                <span className="file-name">{node.name}</span>
                {links.has(node.path) && (
                  <span className="file-link" title="Symlink">
                    <Icon name="link" size={10} />
                  </span>
                )}
              </button>
            )}
            <button
              className="ghost icon"
              title="Rename"
              aria-label={`Rename ${node.name}`}
              onClick={() => setRenaming(node.path)}
            >
              <Icon name="pencil" />
            </button>
            <button
              className={deleting === node.path ? 'danger icon' : 'ghost icon'}
              title={deleting === node.path ? 'Click again to move to the Trash' : 'Move to the Trash'}
              aria-label={`Delete ${node.name}`}
              aria-pressed={deleting === node.path}
              onClick={() => {
                if (deleting !== node.path) return setDeleting(node.path)
                setDeleting('')
                act('docs.delete', { path: `${scratch}/${node.path}` })
              }}
              onBlur={() => setDeleting('')}
            >
              <Icon name="trash" />
            </button>
            {!node.children && DOC.test(node.name) && (
              <button
                className="ghost icon"
                title={pin ? 'Unpin from the board' : 'Pin to the board'}
                aria-label={pin ? `Unpin ${node.name}` : `Pin ${node.name}`}
                aria-pressed={pin}
                onClick={() => togglePin(node)}
              >
                <Icon name="pin" />
              </button>
            )}
          </div>
          {node.children && isOpen && <div className="file-children">{rows(node.children)}</div>}
        </div>
      )
    })

  return (
    <div className="file-tree">
      {shownError && (
        <div style={{ color: 'var(--bad)', padding: '0 6px' }} onClick={() => setError('')}>
          {shownError}
        </div>
      )}
      {!tree ? (
        <div className="empty">Reading {scratch}…</div>
      ) : tree.error ? (
        <div style={{ color: 'var(--bad)', padding: '0 6px' }}>
          Can't read {scratch}: {tree.error}
        </div>
      ) : nodes.length ? (
        rows(nodes)
      ) : (
        <div className="empty">Nothing here yet</div>
      )}
      {!!tree?.truncated && <div className="empty">Only the first 2000 entries are shown</div>}
    </div>
  )
}
