import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { mutate, run, useActions, useExpose, useQuery, type CardProps } from 'switchboard'
import { useDocWatch } from 'docs/lib/doc-path'
import { Icon, type IconName } from 'base/lib/icons'
import { DOC, IMAGE, sendOpenDoc } from 'base/lib/markdown'
import { draftKey, openChat } from 'chat/lib/sessions'
import { useMobile } from 'base/lib/theme'

type Node = { name: string; path: string; children?: Node[] }
type MenuItem = { label: string; onClick: () => void; shortcut?: string; danger?: boolean } | false | undefined

const FILE_ICONS: [RegExp, IconName, string?][] = [
  [/\.(md|markdown)$/i, 'markdown', '#65c1ff'],
  [IMAGE, 'image'],
  [/\.(mp4|mov|webm|mp3|wav|pdf)$/i, 'file-media'],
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

const parentOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), 0))
const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name)

/**
 * The project's scratch folder (`<folder>/temp/<title>`) as an explorer tree, kept current by a `docs.watch` run. Files open in
 * the project's preview, or in their default app when they have none. A context menu (right click, long press,
 * or the row's ⋯) creates, cuts, copies, pastes, renames and trashes entries, and pins documents to the board as `ProjectDoc`
 * tiles; entries can also be dragged onto folders (⌥ to copy). The header's + opens the same menu for the root folder.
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
  const recentChat = useQuery<{ session: string }>('sessions_last_seen', {})?.[0]?.session
  const recentTitle = useQuery<{ title: string }>('sessions_items', { id: recentChat ?? '' })?.[0]?.title
  const pinned = new Set((useQuery<{ id: string }>('ui.tiles', { grid }) ?? []).map(t => t.id))
  const [expanded, setExpanded] = useState(new Set<string>())
  const [error, setError] = useState('')
  const [renaming, setRenaming] = useState('')
  const [creating, setCreating] = useState<{ folder: string; kind: 'file' | 'folder' }>()
  const [menu, setMenu] = useState<{ x: number; y: number; node?: Node }>()
  const [clip, setClip] = useState<{ path: string; copy: boolean }>()
  const [selected, setSelected] = useState('')
  const [dropTarget, setDropTarget] = useState<string>()
  const [pending, setPending] = useState<{ path: string; open: boolean }>()
  const [lastRun, setLastRun] = useState('')
  const runFailure = useQuery<{ state: string; summary: string | null }>('core_runs', { id: lastRun })?.find(
    r => r.state === 'failure',
  )
  const treeRef = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState('')
  const ghost = useRef<HTMLDivElement>(null)
  const spring = useRef<{ path: string; timer: number } | undefined>(undefined)
  const press = useRef<number | undefined>(undefined)
  const pressed = useRef(false)
  const mobile = useMobile()
  const fail = (e: Error) => setError(e.message)
  useDocWatch(scratch)
  const { nodes, byPath } = useMemo(() => {
    const root: Node = { name: '', path: '', children: [] }
    const byPath = new Map([['', root]])
    for (const entry of JSON.parse(tree?.entries ?? '[]') as string[]) {
      const folder = entry.endsWith('/')
      const path = folder ? entry.slice(0, -1) : entry
      const node: Node = { name: path.slice(path.lastIndexOf('/') + 1), path, children: folder ? [] : undefined }
      byPath.get(parentOf(path))?.children!.push(node)
      byPath.set(path, node)
    }
    return { nodes: root.children!, byPath }
  }, [tree?.entries])
  const links = useMemo(() => new Set(JSON.parse(tree?.links ?? '[]') as string[]), [tree?.links])

  const full = (path: string) => (path ? `${scratch}/${path}` : scratch)
  const expand = (...paths: string[]) => setExpanded(current => new Set([...current, ...paths]))
  const expandTo = (path: string) => {
    const ancestors: string[] = []
    for (let at = parentOf(path); at; at = parentOf(at)) ancestors.push(at)
    expand(...ancestors)
  }
  const toggle = (path: string) =>
    setExpanded(current => {
      const next = new Set(current)
      if (!next.delete(path)) next.add(path)
      return next
    })
  const act = (command: string, args: Record<string, unknown>) => {
    setError('')
    run(command, args).then(setLastRun, fail)
  }
  const folderFor = (node?: Node | null) => (!node ? '' : node.children ? node.path : parentOf(node.path))
  const open = (target: HTMLElement, path: string) => {
    if ((DOC.test(path) || IMAGE.test(path)) && sendOpenDoc(target, full(path))) return
    if (!mobile) run('ui.reveal', { path: full(path) }).catch(fail)
  }
  const togglePin = (node: Node) => {
    const path = full(node.path)
    const id = `doc:${path}`
    ;(pinned.has(id)
      ? mutate('ui.tile_remove', { grid, id })
      : mutate('ui.tile_add', {
          grid,
          id,
          component: 'projects/ProjectDoc',
          props: JSON.stringify({ project, path, title: node.name }),
        })
    ).catch(fail)
  }
  const copyText = (text: string) => navigator.clipboard.writeText(text).catch(fail)
  const startCreate = (folder: string, kind: 'file' | 'folder') => {
    if (folder) expand(folder)
    expandTo(folder)
    setCreating({ folder, kind })
  }
  const create = (name: string) => {
    if (!creating) return
    setCreating(undefined)
    const trimmed = name.trim().replace(/^\/+|\/+$/g, '')
    if (!trimmed) return
    const path = join(creating.folder, trimmed)
    expandTo(path)
    if (creating.kind === 'folder') expand(path)
    setPending({ path, open: creating.kind === 'file' })
    act('docs.create', { folder: full(creating.folder), name: trimmed, kind: creating.kind })
  }
  const rename = (node: Node, name: string) => {
    setRenaming('')
    if (!name.trim() || name === node.name) return
    setPending({ path: join(parentOf(node.path), name.trim()), open: false })
    act('docs.rename', { path: full(node.path), name })
  }
  const canPut = (path: string, into: string, copy: boolean) =>
    !!path && (copy || parentOf(path) !== into) && into !== path && !into.startsWith(`${path}/`)
  const put = (path: string, into: string, copy: boolean) => {
    if (!canPut(path, into, copy)) return
    if (into) expand(into)
    if (!copy) setPending({ path: join(into, path.slice(path.lastIndexOf('/') + 1)), open: false })
    act('docs.move', { path: full(path), into: full(into), copy })
  }
  const paste = (into: string) => {
    if (!clip || !byPath.has(clip.path)) return setClip(undefined)
    put(clip.path, into, clip.copy)
    if (!clip.copy) setClip(undefined)
  }
  const trash = (node: Node) => {
    if (selected === node.path) setSelected('')
    act('docs.delete', { path: full(node.path) })
  }
  const openMenu = (x: number, y: number, node?: Node) => {
    if (node) setSelected(node.path)
    setMenu({ x, y, node })
  }

  const selectedNode = renaming || creating ? undefined : byPath.get(selected)
  useExpose({ selected: selectedNode && selected })
  useActions(
    selectedNode
      ? {
          rename: () => setRenaming(selected),
          trash: () => trash(selectedNode),
          copy: () => setClip({ path: selected, copy: true }),
          cut: () => setClip({ path: selected, copy: false }),
          paste: () => paste(folderFor(selectedNode)),
          copy_path: () => copyText(full(selected)),
          copy_relative_path: () => copyText(selected),
        }
      : {},
  )

  useEffect(() => {
    const element = treeRef.current
    if (!element) return
    const onMenu = (e: Event) => {
      const { x, y } = (e as CustomEvent<{ x: number; y: number }>).detail
      openMenu(x, y)
    }
    element.addEventListener('files-menu', onMenu)
    return () => element.removeEventListener('files-menu', onMenu)
  })

  useEffect(() => {
    if (!pending || !byPath.has(pending.path)) return
    const button = treeRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(pending.path)}"]`)
    if (!button) return
    setPending(undefined)
    setSelected(pending.path)
    button.focus()
    button.scrollIntoView({ block: 'nearest' })
    if (pending.open) open(button, pending.path)
  }, [byPath, pending, expanded])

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

  const startDrag = (e: PointerEvent, node: Node) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    const start = { x: e.clientX, y: e.clientY }
    let active = false
    let target: string | undefined
    const targetAt = (x: number, y: number, copy: boolean) => {
      const under = document.elementFromPoint(x, y)
      if (!under || !treeRef.current?.contains(under)) return undefined
      const row = under.closest<HTMLElement>('button[data-path]')
      const over = row && byPath.get(row.dataset.path!)
      if (over?.children && !expanded.has(over.path) && spring.current?.path !== over.path) {
        clearTimeout(spring.current?.timer)
        spring.current = { path: over.path, timer: window.setTimeout(() => expand(over.path), 600) }
      } else if (spring.current && spring.current.path !== over?.path) {
        clearTimeout(spring.current.timer)
        spring.current = undefined
      }
      const into = folderFor(over)
      return canPut(node.path, into, copy) ? into : undefined
    }
    const move = (m: globalThis.PointerEvent) => {
      if (!active && Math.hypot(m.clientX - start.x, m.clientY - start.y) < 5) return
      if (!active) {
        active = true
        setDragging(node.path)
      }
      target = targetAt(m.clientX, m.clientY, m.altKey)
      setDropTarget(target)
      ghost.current?.style.setProperty('transform', `translate(${m.clientX + 12}px, ${m.clientY + 8}px)`)
      ghost.current?.toggleAttribute('data-copy', m.altKey)
    }
    const end = (u?: globalThis.PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('keydown', cancel, true)
      clearTimeout(spring.current?.timer)
      spring.current = undefined
      if (!active) return
      pressed.current = true
      setTimeout(() => (pressed.current = false))
      setDragging('')
      setDropTarget(undefined)
      if (u && target !== undefined) put(node.path, target, u.altKey)
    }
    const cancel = (k: globalThis.KeyboardEvent) => {
      if (k.key !== 'Escape') return
      k.stopPropagation()
      end()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('keydown', cancel, true)
  }
  const cancelPress = () => clearTimeout(press.current)
  const navigate = (e: KeyboardEvent) => {
    if (!/^Arrow(Up|Down|Left|Right)$|^(Home|End)$/.test(e.key) || e.target instanceof HTMLInputElement) return
    const buttons = [...treeRef.current!.querySelectorAll<HTMLElement>('button[data-path]')]
    const at = buttons.indexOf(document.activeElement as HTMLElement)
    const path = buttons[at]?.dataset.path ?? ''
    const node = byPath.get(path)
    e.preventDefault()
    const target =
      e.key === 'Home'
        ? buttons[0]
        : e.key === 'End'
          ? buttons.at(-1)
          : e.key === 'ArrowDown'
            ? buttons[at + 1]
            : e.key === 'ArrowUp'
              ? buttons[Math.max(at - 1, 0)]
              : e.key === 'ArrowRight'
                ? node?.children && !expanded.has(path)
                  ? void expand(path)
                  : node?.children?.length
                    ? buttons[at + 1]
                    : undefined
                : node?.children && expanded.has(path)
                  ? void toggle(path)
                  : buttons.find(b => b.dataset.path === parentOf(path))
    target?.focus()
  }

  const nameInput = (initial: string, label: string, select: number, done: (value: string) => void) => (
    <input
      className="file-rename"
      aria-label={label}
      defaultValue={initial}
      autoFocus
      onFocus={e => e.currentTarget.setSelectionRange(0, select)}
      onKeyDown={e => {
        if (e.key === 'Escape') e.currentTarget.value = initial
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
      }}
      onBlur={e => done(e.currentTarget.value)}
    />
  )
  const creatingRow = (folder: string) =>
    creating?.folder === folder && (
      <div className="file-row">
        <span className="file-new-icon">
          <Icon name={creating.kind === 'folder' ? 'file-directory-fill' : 'file'} />
        </span>
        {nameInput('', creating.kind === 'folder' ? 'New folder name' : 'New file name', 0, create)}
      </div>
    )
  const rows = (nodes: Node[], folder: string): ReactNode => (
    <>
      {creatingRow(folder)}
      {nodes.map(node => {
        const isOpen = expanded.has(node.path)
        const pin = pinned.has(`doc:${full(node.path)}`)
        const [, fileIcon = 'file', color] = FILE_ICONS.find(([pattern]) => pattern.test(node.name)) ?? []
        const extension = node.name.lastIndexOf('.')
        return (
          <div key={node.path} data-drop={node.children && dropTarget === node.path ? '' : undefined}>
            <div
              className="file-row"
              data-selected={selected === node.path ? '' : undefined}
              data-cut={clip && !clip.copy && clip.path === node.path ? '' : undefined}
            >
              {renaming === node.path ? (
                nameInput(
                  node.name,
                  `Rename ${node.name}`,
                  extension > 0 && !node.children ? extension : node.name.length,
                  name => rename(node, name),
                )
              ) : (
                <button
                  className="ghost"
                  title={node.path}
                  data-path={node.path}
                  data-folder={node.children ? '' : undefined}
                  aria-expanded={node.children ? isOpen : undefined}
                  style={{ '--icon': color } as CSSProperties}
                  onFocus={() => setSelected(node.path)}
                  onClick={e => {
                    if (pressed.current) return void (pressed.current = false)
                    setSelected(node.path)
                    node.children ? toggle(node.path) : open(e.currentTarget, node.path)
                  }}
                  onContextMenu={e => {
                    e.preventDefault()
                    e.stopPropagation()
                    openMenu(e.clientX, e.clientY, node)
                  }}
                  onPointerDown={e => {
                    pressed.current = false
                    startDrag(e, node)
                    if (e.pointerType !== 'touch') return
                    const { clientX: x, clientY: y } = e
                    press.current = window.setTimeout(() => {
                      pressed.current = true
                      openMenu(x, y, node)
                    }, 500)
                  }}
                  onPointerUp={cancelPress}
                  onPointerCancel={cancelPress}
                >
                  <Icon
                    name={node.children ? (isOpen ? 'file-directory-open-fill' : 'file-directory-fill') : fileIcon}
                  />
                  <span className="file-name">{node.name}</span>
                  {links.has(node.path) && (
                    <span className="file-link" title="Symlink">
                      <Icon name="link" size={10} />
                    </span>
                  )}
                </button>
              )}
              {pin && (
                <button
                  className="ghost icon"
                  title="Unpin from the board"
                  aria-label={`Unpin ${node.name}`}
                  aria-pressed
                  onClick={() => togglePin(node)}
                >
                  <Icon name="pin" />
                </button>
              )}
              <button
                className="ghost icon"
                title="More"
                aria-label={`Actions for ${node.name}`}
                aria-expanded={menu?.node?.path === node.path}
                onClick={e => {
                  const r = e.currentTarget.getBoundingClientRect()
                  openMenu(r.right, r.bottom + 2, node)
                }}
              >
                <Icon name="kebab-horizontal" />
              </button>
            </div>
            {node.children && isOpen && <div className="file-children">{rows(node.children, node.path)}</div>}
          </div>
        )
      })}
    </>
  )

  const menuNode = menu?.node
  const menuFolder = folderFor(menuNode)
  const menuItems: (MenuItem | '-' | false | '' | null | undefined)[] = menu
    ? [
        { label: 'New file…', onClick: () => startCreate(menuFolder, 'file') },
        { label: 'New folder…', onClick: () => startCreate(menuFolder, 'folder') },
        '-',
        menuNode && { label: 'Cut', shortcut: '⌘X', onClick: () => setClip({ path: menuNode.path, copy: false }) },
        menuNode && { label: 'Copy', shortcut: '⌘C', onClick: () => setClip({ path: menuNode.path, copy: true }) },
        clip &&
          byPath.has(clip.path) && {
            label: `Paste ${clip.path.slice(clip.path.lastIndexOf('/') + 1)}`,
            shortcut: '⌘V',
            onClick: () => paste(menuFolder),
          },
        '-',
        { label: 'Copy path', shortcut: '⌥⌘C', onClick: () => copyText(full(menuNode?.path ?? '')) },
        menuNode && { label: 'Copy relative path', shortcut: '⇧⌥⌘C', onClick: () => copyText(menuNode.path) },
        !mobile && {
          label: 'Reveal in Finder',
          onClick: () => run('ui.reveal', { path: full(menuNode?.path ?? ''), select: true }).catch(fail),
        },
        recentChat &&
          recentTitle && {
            label: `Insert into “${recentTitle.length > 28 ? `${recentTitle.slice(0, 27)}…` : recentTitle}”`,
            onClick: () =>
              mutate('ui.draft_append', { key: draftKey(recentChat), text: full(menuNode?.path ?? '') })
                .then(() => openChat(mobile ? 'mobile' : 'desktop', recentChat))
                .catch(fail),
          },
        '-',
        menuNode &&
          !menuNode.children &&
          DOC.test(menuNode.name) && {
            label: pinned.has(`doc:${full(menuNode.path)}`) ? 'Unpin from board' : 'Pin to board',
            onClick: () => togglePin(menuNode),
          },
        menuNode && { label: 'Rename…', shortcut: 'F2', onClick: () => setRenaming(menuNode.path) },
        menuNode && { label: 'Move to Trash', shortcut: '⌘⌫', danger: true, onClick: () => trash(menuNode) },
      ]
    : []
  const shownItems = menuItems
    .filter((entry): entry is MenuItem | '-' => !!entry)
    .filter((entry, at, all) => entry !== '-' || (at > 0 && at < all.length - 1 && all[at - 1] !== '-'))

  return (
    <div
      ref={treeRef}
      className="file-tree"
      data-drop={dropTarget === '' ? '' : undefined}
      onKeyDown={navigate}
      onContextMenu={e => {
        if (e.target instanceof HTMLInputElement) return
        e.preventDefault()
        openMenu(e.clientX, e.clientY)
      }}
      data-dragging={dragging ? '' : undefined}
    >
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
      ) : nodes.length || creating ? (
        rows(nodes, '')
      ) : (
        <div className="empty" style={{ display: 'flex', gap: 6, justifyContent: 'center', alignItems: 'center' }}>
          Nothing here yet
          <button className="ghost" onClick={() => startCreate('', 'file')}>
            New file
          </button>
          <button className="ghost" onClick={() => startCreate('', 'folder')}>
            New folder
          </button>
        </div>
      )}
      {!!tree?.truncated && <div className="empty">Only the first 2000 entries are shown</div>}
      {dragging && (
        <div ref={ghost} className="chip file-drag-ghost">
          {dragging.slice(dragging.lastIndexOf('/') + 1)}
        </div>
      )}
      {menu && (
        <>
          <div
            className="file-menu-backdrop"
            onClick={() => setMenu(undefined)}
            onContextMenu={e => {
              e.preventDefault()
              e.stopPropagation()
              setMenu(undefined)
            }}
          />
          <div
            className="folder-list menu file-menu"
            role="menu"
            style={{ left: menu.x, top: menu.y }}
            ref={element => {
              if (!element) return
              const box = element.getBoundingClientRect()
              if (box.right > window.innerWidth - 4)
                element.style.left = `${Math.max(4, window.innerWidth - box.width - 4)}px`
              if (box.bottom > window.innerHeight - 4)
                element.style.top = `${Math.max(4, window.innerHeight - box.height - 4)}px`
              if (!element.contains(document.activeElement))
                element.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
            }}
            onKeyDown={e => {
              e.stopPropagation()
              if (e.key === 'Escape') setMenu(undefined)
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
              e.preventDefault()
              const buttons = [...e.currentTarget.querySelectorAll('button')]
              const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
              buttons[(at + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length].focus()
            }}
            onClick={e => {
              e.stopPropagation()
              setMenu(undefined)
            }}
            onContextMenu={e => {
              e.preventDefault()
              e.stopPropagation()
            }}
          >
            {shownItems.map((entry, at) =>
              entry === '-' ? (
                <hr key={at} />
              ) : (
                entry && (
                  <button
                    key={entry.label}
                    role="menuitem"
                    data-danger={entry.danger ? '' : undefined}
                    onClick={entry.onClick}
                  >
                    {entry.label}
                    {!mobile && entry.shortcut && <kbd>{entry.shortcut}</kbd>}
                  </button>
                )
              ),
            )}
          </div>
        </>
      )}
    </div>
  )
}
