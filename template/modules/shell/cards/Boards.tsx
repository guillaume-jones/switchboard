import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { CardSlot, mutate, run, useActions, useExpose, useQuery, type CardProps } from 'switchboard'
import { NEW_CHAT, openChat as showChat, TONES, useArchive, type Session } from 'chat/lib/sessions'
import { newProjectChat, openProject, type ProjectLink } from 'projects/lib/projects'
import { useDraft } from 'base/lib/drafts'
import { ScrollBox } from 'base/lib/memory'
import { ArchiveIcon, ChevronIcon, Icon, TerminalIcon } from 'base/lib/icons'
import { SearchInput } from 'base/lib/search'

type Board = { id: string; title: string; component: string; props: string; current: number }
type ProjectItem = {
  id: number
  title: string
  description: string
  done: number
  folder: string | null
  scratch: string | null
  created_at: number
}
type Terminal = { name: string; cwd: string | null; chat: string | null }
type NavRow = { id: string | null; title: string; component: string; props: string; seq: number }
type ChatDrag = { title: string; from?: number; target?: number; x: number; y: number }
type SectionDrag = { title: string; key: string; target?: string; after?: boolean; x: number; y: number }
type Section = { key: string; title: string; header: ReactNode; items: ReactNode[] }

/** Shown until the first board is added with `ui.add_board`. */
const IMPLICIT_MAIN: Board = { id: 'main', title: 'Main', component: 'base/Grid', props: '{"grid":"main"}', current: 1 }
/** Components with sections of their own in the sidebar, rather than dashboards. */
const BOARD_COMPONENTS = ['chat/Transcript', 'term/Terminal', 'projects/Project']
const SESSIONS = 50
const ARCHIVED = 100
/** How far from the left edge of a phone a swipe opens the drawer, in px. */
const EDGE = 28
const SESSION = 'session:'
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

/**
 * The app shell: a sidebar of dashboards (every board but `Transcript` ones; all but `main` can be closed) and chats
 * (grouped by the lists in setting `workstreams.sidebar_lists` their open items are in, by open project, and ungrouped, in sections reordered by dragging their headers; done projects, archived and agent chats collapsed), both filtered by a search box, with Health at its foot, next to
 * the current board. Each `client` (`desktop`,
 * `mobile`) has its own current board and one chat board, `chat-<client>`, that `openChat` points at a session or
 * at a new chat. On desktop the sidebar collapses to a rail of initials and icons; on `mobile` it is a drawer that follows a swipe from
 * the left edge, and the board gets `layout: "list"`.
 */
export default function Boards({ client }: CardProps<{ client: string }>) {
  const rows = useQuery<Board>('ui.boards', { client })
  const boards = rows?.length === 0 ? [IMPLICIT_MAIN] : (rows ?? [])
  const current = boards.find(board => board.current) ?? boards[0]
  const [drawer, setDrawer] = useState(false)
  const [dragged, setDragged] = useState<number | null>(null)
  const panel = useRef<HTMLElement>(null)
  const drawerOpen = useRef(drawer)
  drawerOpen.current = drawer
  const mobile = client === 'mobile'
  const notified = !!useQuery('sessions_notified')?.length
  const [collapsedDraft, setCollapsedDraft] = useDraft('sidebar-collapsed')
  const collapsed = !mobile && collapsedDraft === '1'
  const toggleSidebar = () => setCollapsedDraft(collapsed ? '' : '1')
  useActions({
    ...(!mobile && { toggle_sidebar: toggleSidebar }),
    ...(!collapsed && {
      find: () => panel.current?.querySelector<HTMLInputElement>('.sidebar-top input')?.select(),
    }),
  })

  useEffect(() => {
    if (!mobile) return
    let gesture: { x: number; y: number; width: number; from: number; shown?: number } | null = null
    const start = (e: TouchEvent) => {
      const { clientX: x, clientY: y } = e.touches[0]
      gesture =
        e.touches.length > 1 || (!drawerOpen.current && x > EDGE)
          ? null
          : { x, y, width: panel.current?.offsetWidth || 300, from: drawerOpen.current ? 1 : 0 }
    }
    const move = (e: TouchEvent) => {
      if (!gesture) return
      const dx = e.touches[0].clientX - gesture.x
      const dy = e.touches[0].clientY - gesture.y
      if (gesture.shown === undefined) {
        if (Math.hypot(dx, dy) < 10) return
        if (Math.abs(dy) > Math.abs(dx) || (gesture.from && dx > 0)) {
          gesture = null
          return
        }
      }
      e.preventDefault()
      gesture.shown = clamp(gesture.from + dx / gesture.width, 0, 1)
      setDragged(gesture.shown)
    }
    const end = () => {
      if (gesture?.shown !== undefined) setDrawer(gesture.from ? gesture.shown > 0.8 : gesture.shown > 0.2)
      gesture = null
      setDragged(null)
    }
    document.addEventListener('touchstart', start, { passive: true })
    document.addEventListener('touchmove', move, { passive: false })
    document.addEventListener('touchend', end)
    document.addEventListener('touchcancel', end)
    return () => {
      document.removeEventListener('touchstart', start)
      document.removeEventListener('touchmove', move)
      document.removeEventListener('touchend', end)
      document.removeEventListener('touchcancel', end)
    }
  }, [mobile])

  const drawerMoving = drawer || dragged !== null
  useEffect(() => {
    if (drawerMoving && document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }, [drawerMoving])

  const shown = dragged ?? (drawer ? 1 : 0)
  const easing = dragged === null ? '.25s cubic-bezier(.2, .8, .2, 1)' : '0s'
  const drawerStyle: CSSProperties | undefined = mobile
    ? {
        transform: shown === 1 ? 'none' : `translateX(calc(${(shown - 1) * 100}% - ${shown ? 0 : 60}px))`,
        transition: `transform ${easing}`,
      }
    : undefined
  useExpose({ board: current?.id, client })
  const props = useMemo(
    () => ({ ...JSON.parse(current?.props || '{}'), ...(mobile && { layout: 'list' }) }),
    [current?.props, mobile],
  )
  const chat = current?.component === 'chat/Transcript' ? (props.session ?? '') : undefined
  const nav = useQuery<NavRow>('shell_nav')
  const chats = useQuery<Session>('sessions.recent', { limit: SESSIONS, hidden: 0, agent: 0 })
  const step = (direction: 1 | -1) => {
    const rows = [
      ...(nav ?? []),
      ...(chats ?? []).map((s, i) => ({
        id: null,
        title: 'Chat',
        component: 'chat/Transcript',
        props: JSON.stringify({ session: s.id }),
        seq: 1000001 + i,
      })),
    ].sort((a, b) => a.seq - b.seq)
    if (!rows.length) return Promise.resolve(0)
    const here = rows.findIndex(n =>
      n.id === null ? chat !== undefined && (JSON.parse(n.props).session ?? '') === chat : n.id === current?.id,
    )
    const next = rows[(here + direction + rows.length) % rows.length]
    return mutate('ui.show', {
      client,
      id: next.id ?? `chat-${client}`,
      title: next.title,
      component: next.component,
      props: next.props,
    })
  }
  useActions({
    next_board: () => step(1).catch(console.error),
    prev_board: () => step(-1).catch(console.error),
    new_chat: () => showChat(client, '').catch(console.error),
  })

  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      {mobile && (
        <div
          className="backdrop"
          style={{ opacity: shown, pointerEvents: shown ? 'auto' : 'none', transition: `opacity ${easing}` }}
          onClick={() => setDrawer(false)}
        />
      )}
      <Sidebar
        boards={boards.filter(board => !BOARD_COMPONENTS.includes(board.component))}
        current={chat === undefined ? current?.id : undefined}
        chat={chat}
        client={client}
        onPick={() => setDrawer(false)}
        onNext={() => step(1)}
        collapsed={collapsed}
        notified={notified}
        onToggle={mobile ? undefined : toggleSidebar}
        panel={panel}
        style={drawerStyle}
      />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
        {mobile && (
          <div
            className={
              chat !== undefined || current?.component === 'projects/Project' ? 'mobile-bar floating' : 'mobile-bar'
            }
          >
            <button
              className="ghost icon"
              title="Menu"
              aria-label="Menu"
              onClick={() => setDrawer(true)}
              style={{ position: 'relative' }}
            >
              <Icon name="three-bars" size={16} />
              {notified && (
                <span className="dot" style={{ position: 'absolute', top: 6, right: 6, background: 'var(--notify)' }} />
              )}
            </button>
            {chat === undefined && current?.component !== 'projects/Project' && (
              <span className="heading">{current?.title}</span>
            )}
          </div>
        )}
        <ScrollBox
          memory={`board:${current?.id}/${chat ?? ''}`}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            overscrollBehavior: 'contain',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {current && (
            <CardSlot
              key={`${current.id}/${chat ?? ''}`}
              component={current.component}
              props={props}
              id={`board:${current.id}`}
            />
          )}
        </ScrollBox>
      </div>
    </div>
  )
}

type SidebarProps = {
  boards: Board[]
  current?: string
  chat?: string
  client: string
  onPick: () => void
  onNext: () => Promise<unknown>
  collapsed: boolean
  notified: boolean
  onToggle?: () => void
  panel: RefObject<HTMLElement | null>
  style?: CSSProperties
}

function Sidebar({
  boards,
  current,
  chat,
  client,
  onPick,
  onNext,
  collapsed,
  notified,
  onToggle,
  panel,
  style,
}: SidebarProps) {
  const [showArchived, setShowArchived] = useState(false)
  const [showAgents, setShowAgents] = useState(false)
  const [search, setSearch] = useState('')
  const needle = collapsed ? '' : search.trim().toLowerCase()
  const matches = (...texts: (string | null)[]) => !needle || texts.some(text => text?.toLowerCase().includes(needle))
  const archivedShown = showArchived || !!needle
  const agentsShown = showAgents || !!needle
  const archivedQueried = useRef(false)
  const agentsQueried = useRef(false)
  archivedQueried.current ||= archivedShown
  agentsQueried.current ||= agentsShown
  const sessions = (useQuery<Session>('sessions.recent', { limit: SESSIONS, hidden: 0, agent: 0 }) ?? []).filter(s =>
    matches(s.title, s.cwd),
  )
  const archived = (
    useQuery<Session>('sessions.recent', { limit: archivedQueried.current ? ARCHIVED : 0, hidden: 1, agent: 0 }) ?? []
  ).filter(s => matches(s.title, s.cwd))
  const agentChats = (
    useQuery<Session>('sessions.recent', { limit: agentsQueried.current ? ARCHIVED : 0, hidden: 1, agent: 1 }) ?? []
  ).filter(s => matches(s.title, s.cwd))
  const dashboards = boards.filter(board => matches(board.title))
  const [showDoneProjects, setShowDoneProjects] = useState(false)
  const [naming, setNaming] = useState(false)
  const [opening, setOpening] = useState<string>()
  const allProjects = useQuery<ProjectItem>('workstreams_items', { list: 'projects' })
  useEffect(() => {
    const created = allProjects?.filter(p => p.title === opening).sort((a, b) => b.id - a.id)[0]
    if (!created) return
    setOpening(undefined)
    openProject(client, created.id, created.title).catch(console.error)
    onPick()
  }, [allProjects, opening])
  const projects = (allProjects ?? [])
    .filter(p => matches(p.title, p.folder))
    .sort((a, b) => b.created_at - a.created_at)
  const openProjects = projects.filter(p => !p.done)
  const doneProjects = projects.filter(p => p.done)
  const doneShown = showDoneProjects || !!needle
  const sessionLinks =
    useQuery<{ project: number; ref: string; item: number }>('workstreams_project_refs', { type: 'session' }) ?? []
  const linked = new Set(sessionLinks.map(l => `${l.project} ${l.ref}`))
  const projectChats = (project: number) => sessions.filter(s => linked.has(`${project} ${SESSION}${s.id}`))
  const nestedIds = new Set(openProjects.flatMap(p => projectChats(p.id)).map(s => s.id))
  const openTools = useQuery<{ session: string; name: string }>('shell_open_tools') ?? []
  const lists = (useQuery<{ value: string }>('config_entries', { key: 'workstreams.sidebar_lists' })?.[0]?.value ?? '')
    .split('\n')
    .map(line => line.trim().match(/^(\S+)\s*(.*)$/))
    .flatMap(m => (m ? [{ list: m[1], title: m[2] || m[1] }] : []))
  const listChatRows = useQuery<{ ref: string; list: string }>(
    'workstreams_list_chats',
    lists.length ? {} : { list: '' },
  )
  const listed = new Set(listChatRows?.map(l => `${l.list} ${l.ref}`))
  const listChats = (list: string) =>
    sessions.filter(s => !nestedIds.has(s.id) && listed.has(`${list} ${SESSION}${s.id}`))
  const listedIds = new Set(lists.flatMap(l => listChats(l.list)).map(s => s.id))
  const ungrouped = sessions.filter(s => !nestedIds.has(s.id) && !listedIds.has(s.id))
  const [startingChat, setStartingChat] = useState<ProjectItem>()
  const [chatDrag, setChatDrag] = useState<ChatDrag | null>(null)
  const dragged = useRef(false)
  const provisionalTitles = useRef(new Set<string>())
  const [sectionDrag, setSectionDrag] = useState<SectionDrag | null>(null)
  const [sectionOrderDraft, setSectionOrder] = useDraft('sidebar-sections')
  const sectionOrder: string[] = sectionOrderDraft ? JSON.parse(sectionOrderDraft) : []
  const followPointer = (
    e: ReactPointerEvent<HTMLElement>,
    move: (ev: PointerEvent) => void,
    end: () => void,
    drop: () => void,
  ) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    const { clientX: startX, clientY: startY } = e
    let moving = false
    const onMove = (ev: PointerEvent) => {
      if (!moving && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return
      if (!moving) {
        document.documentElement.toggleAttribute('data-dragging', true)
        window.getSelection()?.removeAllRanges()
      }
      moving = true
      move(ev)
    }
    const stop = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      document.documentElement.removeAttribute('data-dragging')
      end()
      if (!moving || ev.type === 'pointercancel') return
      dragged.current = true
      setTimeout(() => (dragged.current = false))
      drop()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }
  const startChatDrag = (e: ReactPointerEvent<HTMLElement>, session: Session, from?: number) => {
    let drag: ChatDrag | null = null
    followPointer(
      e,
      ev => {
        const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-project]')
        drag = {
          title: session.title,
          from,
          target: hit ? Number(hit.dataset.project) : undefined,
          x: ev.clientX,
          y: ev.clientY,
        }
        setChatDrag(drag)
      },
      () => setChatDrag(null),
      () => {
        if (!drag || drag.target === from) return
        const ref = SESSION + session.id
        const writes = [
          ...sessionLinks
            .filter(l => l.project === from && l.ref === ref)
            .map(l => mutate('workstreams.link_remove', { item: l.item, ref })),
          ...(drag.target === undefined ? [] : [mutate('workstreams.link_add', { item: drag.target, ref, label: '' })]),
        ]
        Promise.all(writes).catch(console.error)
      },
    )
  }
  const startSectionDrag = (e: ReactPointerEvent<HTMLElement>, section: Section) => {
    if (needle) return
    let drag: SectionDrag | null = null
    followPointer(
      e,
      ev => {
        const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-section]')
        const rect = hit?.getBoundingClientRect()
        drag = {
          title: section.title,
          key: section.key,
          target: hit ? hit.dataset.section : drag?.target,
          after: rect ? ev.clientY > rect.top + rect.height / 2 : drag?.after,
          x: ev.clientX,
          y: ev.clientY,
        }
        setSectionDrag(drag)
      },
      () => setSectionDrag(null),
      () => {
        if (!drag?.target || drag.target === section.key) return
        const keys = orderedSections.map(s => s.key).filter(key => key !== section.key)
        keys.splice(keys.indexOf(drag.target) + (drag.after ? 1 : 0), 0, section.key)
        setSectionOrder(JSON.stringify(keys))
      },
    )
  }
  const dragHint =
    chatDrag &&
    (chatDrag.target === chatDrag.from
      ? undefined
      : chatDrag.target !== undefined
        ? `Add to ${projects.find(p => p.id === chatDrag.target)?.title ?? 'project'}`
        : 'Remove from project')
  const pick = (write: string, args: Record<string, string | number>) => {
    mutate(write, args).catch(console.error)
    onPick()
  }
  const openChat = (session: string) => {
    showChat(client, session).catch(console.error)
    onPick()
  }
  const archive = useArchive(client)
  const terminals = useQuery<Terminal>('term_items')
  const shownTerminals = (terminals ?? []).filter(t => !t.chat && matches(t.name, t.cwd))
  const openTerminal = (name: string, cwd: string, chat: string) => {
    run('term.open', { name, cwd, chat }).catch(console.error)
    pick('ui.show', {
      client,
      id: `term:${name}`,
      title: name,
      component: 'term/Terminal',
      props: JSON.stringify({ name }),
    })
  }
  const projectHeader = (p: ProjectItem, onPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void) => (
    <NavItem
      key={p.id}
      current={current === `project:${p.id}`}
      project={p.id}
      name={p.title}
      dropTarget={!!chatDrag && chatDrag.target === p.id && chatDrag.from !== p.id}
      group
      onPointerDown={onPointerDown}
      onClick={() => {
        if (dragged.current) return
        openProject(client, p.id, p.title).catch(console.error)
        onPick()
      }}
      title={p.folder ? `${p.title}\n${p.folder}` : p.title}
      action={
        !p.done && (
          <button
            title={`New chat in ${p.title}`}
            aria-label={`New chat in ${p.title}`}
            className="ghost icon small hover-action"
            aria-pressed={chat === `${NEW_CHAT}project-${p.id}`}
            onClick={() => {
              setStartingChat(p)
              onPick()
            }}
          >
            <PlusIcon />
          </button>
        )
      }
    >
      <span className="nav-icon">
        <Icon name="briefcase" size={12} />
      </span>
      <span className="label" style={p.done ? { opacity: 0.6, textDecoration: 'line-through' } : undefined}>
        {p.title}
      </span>
    </NavItem>
  )
  const sessionItem = (session: Session, isArchived: boolean, project?: number) => {
    const finished = new Date(session.updated.replace(' ', 'T'))
    const finishedLabel = ['working', 'waiting'].includes(session.status)
      ? ''
      : finished.toDateString() === new Date().toDateString()
        ? finished.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : finished.toLocaleDateString([], { month: 'short', day: 'numeric' })
    if (session.provisional) provisionalTitles.current.add(session.id)
    const tool = openTools.find(t => t.session === session.id)
    const written = !session.provisional && provisionalTitles.current.has(session.id)
    return (
      <NavItem
        key={session.id}
        current={chat === session.id}
        project={project}
        name={session.title}
        onPointerDown={e => startChatDrag(e, session, project)}
        onClick={() => !dragged.current && openChat(session.id)}
        title={`${session.title}\n${session.status.replace('_', ' ')} · ${session.cwd ?? 'No folder'} · ${session.updated}`}
        action={
          <button
            title={isArchived ? 'Unarchive' : 'Archive'}
            aria-label={isArchived ? 'Unarchive' : 'Archive'}
            className="ghost icon small hover-action"
            onClick={() =>
              (isArchived
                ? mutate('sessions.unhide', { id: session.id })
                : archive(session.id, chat === session.id)
              ).catch(console.error)
            }
          >
            <ArchiveIcon unarchive={isArchived} />
          </button>
        }
      >
        <span className="nav-icon">
          <span
            className="dot"
            data-tone={TONES[session.status]}
            data-status={session.status}
            data-unread={session.unread ? '' : undefined}
            data-read={session.unread ? undefined : ''}
          />
        </span>
        <span className="label">
          <span
            className="session-title"
            data-provisional={session.provisional ? '' : undefined}
            data-written={written ? '' : undefined}
            onAnimationEnd={() => provisionalTitles.current.delete(session.id)}
          >
            {session.title}
          </span>
          <span className="sub">
            {session.cwd?.split('/').pop() || 'No folder'}
            {finishedLabel && ` · ${finishedLabel}`}
          </span>
        </span>
        {tool && <span className="dot open-tool" title={`${tool.name} is open`} />}
      </NavItem>
    )
  }

  const sections = [
    ...lists.map(({ list, title }) => {
      const items = listChats(list)
      const section: Section = {
        key: `list:${list}`,
        title,
        header: items.length > 0 && (
          <NavItem
            current={false}
            group
            name={title}
            title={`${title}: open the main dashboard`}
            onPointerDown={e => startSectionDrag(e, section)}
            onClick={() => !dragged.current && pick('ui.set_board', { client, id: IMPLICIT_MAIN.id })}
          >
            <span className="nav-icon">
              <Icon name="checklist" size={12} />
            </span>
            <span className="label">{title}</span>
          </NavItem>
        ),
        items: items.map(session => sessionItem(session, false)),
      }
      return section
    }),
    ...openProjects.map(p => {
      const section: Section = {
        key: `project:${p.id}`,
        title: p.title,
        header: projectHeader(p, e => startSectionDrag(e, section)),
        items: projectChats(p.id).map(session => sessionItem(session, false, p.id)),
      }
      return section
    }),
    {
      key: 'ungrouped',
      title: 'Ungrouped',
      header: (
        <div
          className="nav-group"
          onPointerDown={e => startSectionDrag(e, sections[sections.length - 1])}
          data-drop-target={chatDrag && chatDrag.from !== undefined && chatDrag.target === undefined ? '' : undefined}
        >
          <span className="nav-icon">
            <Icon name="inbox" size={12} />
          </span>
          <span className="label">Ungrouped</span>
          <button
            title="New chat"
            aria-label="New chat"
            className="ghost icon small"
            aria-pressed={chat === ''}
            onClick={() => openChat('')}
          >
            <PlusIcon />
          </button>
        </div>
      ),
      items: ungrouped.map(session => sessionItem(session, false)),
    },
  ]
  const orderedSections = [...sections].sort((a, b) => sectionOrder.indexOf(a.key) - sectionOrder.indexOf(b.key))
  const ghost = chatDrag ?? sectionDrag
  const ghostHint = chatDrag ? dragHint : undefined

  return (
    <nav className={collapsed ? 'sidebar collapsed' : 'sidebar'} ref={panel} style={style}>
      {startingChat && (
        <StartProjectChat
          key={startingChat.id}
          item={startingChat}
          client={client}
          onStarted={() => setStartingChat(undefined)}
        />
      )}
      <div className="sidebar-top">
        <SearchInput
          type="search"
          value={search}
          onChange={e => setSearch(e.target.value)}
          onClear={() => setSearch('')}
          onKeyDown={e => e.key === 'Escape' && setSearch('')}
          placeholder="Search"
          aria-label="Search dashboards and chats"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
        />
        {onToggle && (
          <button
            className="ghost icon"
            title={collapsed ? 'Show sidebar' : 'Hide sidebar'}
            aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'}
            onClick={onToggle}
            style={{ position: 'relative' }}
          >
            <Icon name={collapsed ? 'sidebar-collapse' : 'sidebar-expand'} size={14} />
            {collapsed && notified && (
              <span className="dot" style={{ position: 'absolute', top: 4, right: 4, background: 'var(--notify)' }} />
            )}
          </button>
        )}
      </div>
      <div className="sidebar-scroll">
        <div className="sidebar-section">
          <span className="heading">Dashboards</span>
          {needle && dashboards.length === 0 && <span className="sub nav-note">No matches</span>}
          {dashboards.map(board => (
            <NavItem
              key={board.id}
              current={board.id === current}
              name={board.title}
              onClick={() => pick('ui.set_board', { client, id: board.id })}
              title={board.title}
              action={
                board.id !== IMPLICIT_MAIN.id && (
                  <button
                    title="Close"
                    aria-label={`Close ${board.title}`}
                    className="ghost icon small hover-action"
                    onClick={() => mutate('ui.close_board', { id: board.id }).catch(console.error)}
                  >
                    ×
                  </button>
                )
              }
            >
              <span className="nav-icon">
                <GridIcon />
              </span>
              <span className="label">{board.title}</span>
            </NavItem>
          ))}
        </div>
        <div className="sidebar-section">
          <div className="heading">
            Projects
            <button
              title="New project"
              aria-label="New project"
              className="ghost icon small"
              onClick={() => {
                if (collapsed) onToggle?.()
                setNaming(true)
              }}
            >
              <Icon name="briefcase-plus" size={14} />
            </button>
          </div>
          {naming && (
            <form
              onSubmit={e => {
                e.preventDefault()
                const title = new FormData(e.currentTarget).get('title')?.toString().trim()
                setNaming(false)
                if (title)
                  mutate('workstreams.add', { list: 'projects', title }).then(() => setOpening(title), console.error)
              }}
            >
              <input
                name="title"
                autoFocus
                placeholder="Project name"
                aria-label="Project name"
                style={{ width: '100%' }}
                onBlur={e => !e.currentTarget.value.trim() && setNaming(false)}
                onKeyDown={e => e.key === 'Escape' && setNaming(false)}
              />
            </form>
          )}
          {needle && sessions.length === 0 && openProjects.length === 0 && (
            <span className="sub nav-note">No matches</span>
          )}
          {orderedSections.map(
            section =>
              (section.header || section.items.length > 0) && (
                <div
                  key={section.key}
                  className="nav-section"
                  data-section={section.key}
                  data-drop={
                    sectionDrag?.target === section.key && sectionDrag.key !== section.key
                      ? sectionDrag.after
                        ? 'after'
                        : 'before'
                      : undefined
                  }
                >
                  {section.header}
                  {section.items}
                </div>
              ),
          )}
        </div>
        <div className="sidebar-section sidebar-divider">
          <Fold
            label="Archived"
            icon={<Icon name="archive" />}
            title="Archived chats"
            open={archivedShown}
            onToggle={() => setShowArchived(!showArchived)}
          >
            {archived.length === 0 && (
              <span className="sub nav-note">{needle ? 'No matches' : 'No archived chats'}</span>
            )}
            {archived.map(session => sessionItem(session, true))}
          </Fold>
          <Fold
            label="Automations"
            icon={<Icon name="dependabot" />}
            title="Archived chats started by agents and automations"
            open={agentsShown}
            onToggle={() => setShowAgents(!showAgents)}
          >
            {agentChats.length === 0 && (
              <span className="sub nav-note">{needle ? 'No matches' : 'No agent chats'}</span>
            )}
            {agentChats.map(session => sessionItem(session, true))}
          </Fold>
          {doneProjects.length > 0 && (
            <Fold
              label="Done projects"
              icon={<Icon name="check-circle" />}
              title="Done projects"
              open={doneShown}
              onToggle={() => setShowDoneProjects(!showDoneProjects)}
            >
              {doneProjects.map(p => projectHeader(p))}
            </Fold>
          )}
        </div>
        <div className="sidebar-section">
          <div className="heading">
            Terminals
            <button
              title="New terminal"
              aria-label="New terminal"
              className="ghost icon small"
              onClick={() => {
                const taken = new Set((terminals ?? []).map(t => t.name))
                let n = 1
                while (taken.has(`t${n}`)) n++
                openTerminal(`t${n}`, '', '')
              }}
            >
              <PlusIcon />
            </button>
          </div>
          {needle && shownTerminals.length === 0 && <span className="sub nav-note">No matches</span>}
          {shownTerminals.map(t => (
            <NavItem
              key={t.name}
              current={current === `term:${t.name}`}
              name={t.name}
              onClick={() => openTerminal(t.name, t.cwd ?? '', '')}
              title={`${t.name}\n${t.cwd ?? ''}`}
              action={
                <button
                  title="Close"
                  aria-label={`Close terminal ${t.name}`}
                  className="ghost icon small hover-action"
                  onClick={() => {
                    const away = current === `term:${t.name}` ? onNext() : Promise.resolve()
                    away.then(() => run('term.close', { name: t.name })).catch(console.error)
                  }}
                >
                  ×
                </button>
              }
            >
              <span className="nav-icon">
                <TerminalIcon size={12} />
              </span>
              <span className="label">
                {t.name}
                <span className="sub">{t.cwd?.split('/').pop() || '~'}</span>
              </span>
            </NavItem>
          ))}
        </div>
      </div>
      <div className="sidebar-footer">
        <CardSlot component="Health" id="health" />
      </div>
      {ghost && (
        <div className="chat-drag" style={{ left: ghost.x + 12, top: ghost.y + 8 }}>
          {ghost.title}
          {ghostHint && <span className="sub">{ghostHint}</span>}
        </div>
      )}
    </nav>
  )
}

/** Opens a project's new chat once its links (`workstreams_project_links`) have loaded. */
function StartProjectChat({ item, client, onStarted }: { item: ProjectItem; client: string; onStarted: () => void }) {
  const links = useQuery<ProjectLink>('workstreams_project_links', { project: item.id })
  useEffect(() => {
    if (!links) return
    newProjectChat(client, item, links).catch(console.error)
    onStarted()
  }, [!links])
  return null
}

type NavItemProps = {
  current: boolean
  onClick: () => void
  title: string
  name?: string
  action?: ReactNode
  children: ReactNode
  project?: number
  group?: boolean
  dropTarget?: boolean
  onPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void
}

/** A row that acts as a button; `action` is a button of its own whose clicks don't reach the row. The collapsed sidebar shows the initials of `name` instead of the row. */
function NavItem({
  current,
  onClick,
  title,
  name,
  action,
  children,
  project,
  group,
  dropTarget,
  onPointerDown,
}: NavItemProps) {
  const onKeyDown = (e: KeyboardEvent) => e.target === e.currentTarget && e.key === 'Enter' && onClick()
  const words = name?.split(/[^\p{L}\p{N}]+/u).filter(Boolean) ?? []
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '').slice(0, 2)).toUpperCase()
  return (
    <div
      role="button"
      tabIndex={0}
      className={group ? 'nav-item group' : 'nav-item'}
      data-project={project}
      aria-current={current ? 'page' : undefined}
      data-drop-target={dropTarget ? '' : undefined}
      onPointerDown={onPointerDown}
      title={title}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {name && <span className="nav-initials rail-only">{initials}</span>}
      {children}
      {action && (
        <span className="nav-action" onClick={e => e.stopPropagation()}>
          {action}
        </span>
      )}
    </div>
  )
}

type FoldProps = {
  label: string
  title: string
  icon: ReactNode
  open: boolean
  onToggle: () => void
  children: ReactNode
}

function Fold({ label, title, icon, open, onToggle, children }: FoldProps) {
  return (
    <>
      <NavItem current={false} onClick={onToggle} title={title}>
        <span className="nav-icon">
          <ChevronIcon open={open} />
        </span>
        <span className="nav-icon rail-only" data-open={open ? '' : undefined}>
          {icon}
        </span>
        <span className="label fold-label" data-open={open ? '' : undefined}>
          {label}
        </span>
      </NavItem>
      <div className="collapse" data-open={open ? '' : undefined}>
        <div className="nav-list">{children}</div>
      </div>
    </>
  )
}

function PlusIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <path d="M6 1.5v9M1.5 6h9" />
    </svg>
  )
}

function GridIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3">
      <rect x="1" y="1" width="4" height="4" rx="1" />
      <rect x="7" y="1" width="4" height="4" rx="1" />
      <rect x="1" y="7" width="4" height="4" rx="1" />
      <rect x="7" y="7" width="4" height="4" rx="1" />
    </svg>
  )
}
