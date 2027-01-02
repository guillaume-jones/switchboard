import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { CardSlot, mutate, Ref, Region, run, useActions, useExpose, useQuery, type CardProps } from 'switchboard'
import {
  BUBBLE,
  Bubble,
  busy,
  Composer,
  draftKey,
  FolderPicker,
  DecisionPanel,
  hostName,
  MessageBox,
  MODELS,
  ModelSelect,
  NEW_CHAT,
  openChat,
  type ChatContext,
  QueuedMessage,
  short,
  Spinner,
  tilde,
  useArchive,
  useBackends,
  useDraft,
  useQuotes,
  useSending,
  isCompact,
  Sending,
  setDraft,
  withAttachments,
  WAITING,
  TONES,
  type Attachment,
  type Session,
} from './lib/sessions'
import { useMobile } from 'base/lib/theme'
import { ArchiveIcon, Icon, TerminalIcon, type IconName } from 'base/lib/icons'
import { copyCode, IMAGE, renderMarkdown, TXT } from 'base/lib/markdown'
import { Actions } from 'base/lib/actions'
import { Preview } from 'base/lib/preview'
import { FindBar } from 'base/lib/find'
import { Doc } from 'docs/lib/doc'
import { GridTiles } from 'base/lib/tiles'
import { useRemembered } from 'base/lib/memory'
import { Diff } from './lib/diff'
import { ImageView, isUnsent } from './lib/image'
import { LoginWarning } from './lib/login'
import { Panel } from './lib/panel'
import { quoteSelection } from './lib/quote'
import { parseReactions, Reactions, takeReactions, useReactions } from './lib/reactions'
import { ChatArchived, dictateHotkey, useCancelDictation } from './lib/dictate'

type Message = {
  uuid: string
  at: string
  role: string
  text: string
  tokens: number | null
  model: string | null
  tool_id: string | null
  tool_name: string | null
  is_error: number | null
}
type Subagent = {
  id: string
  description: string | null
  agent_type: string | null
  background: number
  activity: string | null
  started_at: string | null
  updated_at: string | null
  done: number
  tool_id: string | null
  model: string | null
  effort: string | null
  cwd: string | null
  status: string | null
  parent: string | null
  tokens: number | null
}

const clip = (text: string | null, max: number) =>
  text && text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
const modelName = (model: string | null | undefined) => {
  const family = MODELS.find(f => model?.includes(f))
  return family ? family[0].toUpperCase() + family.slice(1) : model
}
const StatusDot = ({ status }: { status: string }) => (
  <span
    className="dot"
    data-status={status}
    data-tone={TONES[status]}
    title={status.replace('_', ' ')}
    style={{ display: 'inline-grid', margin: '0 2px' }}
  />
)

const SKILL = /^Base directory for this skill: .*\/([^/\n]+)$/m
const TOOL_LINE: CSSProperties = {
  margin: '4px 0 0',
  color: 'var(--muted)',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 12,
  whiteSpace: 'pre-wrap',
}
const COMPACT: CSSProperties = { ...BUBBLE, background: 'color-mix(in srgb, #a78bfa 20%, transparent)' }
const INTERRUPTED: CSSProperties = {
  ...BUBBLE,
  background: 'color-mix(in srgb, var(--bad) 20%, transparent)',
  color: 'var(--bad)',
  fontSize: 12,
}
const THOUGHT: CSSProperties = { ...BUBBLE, color: 'var(--muted)', fontSize: 12, fontStyle: 'italic' }
const SUMMARY: CSSProperties = { cursor: 'pointer', color: 'var(--muted)', fontSize: 12 }
type ThreadRow = Omit<Message, 'uuid' | 'at'> & {
  thread: string
  fork_uuid: string
  uuid: string | null
  at: string | null
}

/** The latest message worth showing, and the tokens Claude has spent since it. */
function turnProgress(messages: Message[]) {
  const lastVisible = messages.findLast(m => !isTool(m) && m.role !== 'thinking')
  const visibleAt = lastVisible ? messages.indexOf(lastVisible) : -1
  const context = messages.findLast(m => m.tokens)?.tokens ?? 0
  const baseline =
    lastVisible?.tokens ??
    messages.slice(0, visibleAt).findLast(m => m.tokens)?.tokens ??
    messages.slice(visibleAt + 1).find(m => m.tokens)?.tokens ??
    context
  return { lastVisible, spent: context - baseline }
}

const confirmStop = (subagents: number) =>
  !subagents ||
  window.confirm(
    `Stop Claude and ${subagents === 1 ? 'a running subagent' : `${subagents} running subagents`}? Their unfinished work is lost.`,
  )

/** Cuts the session back to before `message` and puts its text in the message box, stopping Claude if it is working. */
const editMessage = async (
  session: Session,
  { uuid, text }: Message,
  subagents: number,
  composer: () => HTMLTextAreaElement | null | undefined,
) => {
  if (!(await confirmStop(subagents))) return
  await mutate('sessions.rewind', { session: session.id, uuid })
  const unsent = takeReactions(session.id, text)
  setDraft(draftKey(session.id), unsent)
  requestAnimationFrame(() => {
    const box = composer()
    box?.focus()
    box?.setSelectionRange(unsent.length, unsent.length)
  })
  if (busy(session)) await run('sessions.stop', { session: session.id })
}

const canEdit = (session: Session) => !session.live || session.kind === 'background'
const canStop = (session: Session) => busy(session) && session.kind === 'background'
const stopChat = async (session: Session, subagents: number) => {
  if (!(await confirmStop(subagents))) return
  await run('sessions.stop', { session: session.id })
}

/**
 * A fork of the chat (`sessions.forks`), shown under the reply it was forked from with its own message box: open when it
 * starts while the chat is shown, collapsed otherwise. Opening it as a chat also lists it with the others.
 */
function Thread({
  id,
  rows,
  open: startOpen,
  onRunCode,
  onError,
}: {
  id: string
  rows: ThreadRow[]
  open: boolean
  onRunCode: (code: string) => void
  onError: (message: string) => void
}) {
  const session = useQuery<Session>('sessions_items', { id })?.[0]
  const client = useMobile() ? 'mobile' : 'desktop'
  const [open, setOpen] = useRemembered(`thread:${id}`, startOpen)
  const box = useRef<HTMLDivElement>(null)
  useQuotes(box, id, 'textarea')
  useEffect(() => {
    if (startOpen) box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [])
  const messages = useMemo(() => rows.filter(m => m.uuid) as (ThreadRow & Message)[], [rows])
  const sending = useSending(id, messages)
  const reactions = useReactions(id, messages)
  const asked = parseReactions(messages[0]?.text ?? '').text
  const preview =
    asked
      .split('\n')
      .filter(line => !line.startsWith('>'))
      .join(' ')
      .trim() || asked
  const replies = messages.filter(m => m.role === 'assistant' && !isTool(m)).length
  const model = modelName(messages.findLast(m => m.model)?.model ?? session?.model)
  const working = !session || busy(session)
  const fail = (e: Error) => onError(e.message)
  const uncached = useQuery('sessions_transcripts', { session: id })?.length === 0
  useEffect(() => {
    if (uncached) run('sessions.transcript', { session: id }).catch(fail)
  }, [uncached])
  useEffect(() => {
    if (session) mutate('sessions.seen', { session: id }).catch(console.error)
  }, [id, !session, session?.unread])
  const decision = session?.decision && WAITING.includes(session.status) ? JSON.parse(session.decision) : null
  const { live, finishedByCall, calledBelow, running, backend } = useSubagents(id, session, !!session)
  const below = useMemo(() => calledBelow, [finishedByCall, session?.cwd, backend?.label])
  const { items } = useTranscriptItems({
    messages,
    folder: session?.cwd ?? null,
    working,
    onRunCode,
    below,
    onEdit:
      session && canEdit(session)
        ? m => editMessage(session, m, live.length, () => box.current?.querySelector('textarea')).catch(fail)
        : undefined,
  })
  const { lastVisible, spent } = turnProgress(messages)
  const compacting = sending.find(isCompact)
  const last = messages.at(-1)
  const typing = working && !compacting && !(last?.role === 'assistant' && !isTool(last))
  const stop = session && canStop(session) ? () => stopChat(session, live.length).catch(fail) : undefined
  const openFork = () =>
    mutate('sessions.fork_open', { session: id })
      .then(() => openChat(client, id))
      .catch(fail)
  return (
    <Region name="thread" actions={{ stop: () => stop?.() }}>
      <Reactions.Provider value={reactions}>
        <div ref={box} className="thread">
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className="ghost small thread-toggle"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              <Icon name={open ? 'chevron-down' : 'chevron-right'} /> <Icon name="repo-forked" />{' '}
              {session && <StatusDot status={session.status} />} {replies} {replies === 1 ? 'reply' : 'replies'}
              {model && ` · ${model}`}
            </button>
            {!open && (
              <span className="ellipsis" style={{ flex: 1, minWidth: 0, color: 'var(--muted)', fontSize: 12 }}>
                {preview}
              </span>
            )}
            <button
              type="button"
              className="ghost icon small"
              style={{ marginLeft: 'auto' }}
              title="Open as a chat"
              aria-label="Open as a chat"
              onClick={openFork}
            >
              <Icon name="link-external" />
            </button>
          </div>
          <div className="collapse" data-open={open || undefined}>
            <div>
              {items}
              {session && <Sending session={session} sends={sending} onError={onError} />}
              {typing && (
                <div style={{ ...BUBBLE, borderBottom: 'none' }}>
                  <Working since={lastVisible?.at} tokens={spent} />
                </div>
              )}
              {compacting && (
                <div style={{ ...BUBBLE, borderBottom: 'none' }}>
                  <Working since={new Date(compacting.at).toISOString()} icon="fold" label="Compacting" />
                </div>
              )}
              {running}
              {decision && session && <DecisionPanel session={session} decision={decision} onError={onError} />}
              {session && <QueuedMessage session={session} onError={onError} />}
              {session && <Composer session={session} onStop={stop} onError={onError} />}
            </div>
          </div>
        </div>
      </Reactions.Provider>
    </Region>
  )
}

/** A subagent's transcript under a one-line toggle, loaded once first opened. Subagents cannot be messaged, so there is no message box. */
function SubagentItem({
  agent,
  folder,
  live,
  backend,
  fresh,
}: {
  agent: Subagent
  folder: string | null
  live: boolean
  backend?: string
  fresh: boolean
}) {
  const [open, setOpen] = useRemembered(`subagent:${agent.id}`, false)
  const opened = useRef(false)
  opened.current ||= open
  const model = modelName(agent.model)
  const label = [agent.description ?? agent.agent_type ?? 'Subagent', model].filter(Boolean).join(' · ')
  const params = [backend, model, agent.effort, agent.cwd && short(agent.cwd)].filter(Boolean)
  return (
    <div className={fresh ? 'thread subagent fade-in' : 'thread subagent'}>
      <button
        type="button"
        className="ghost small thread-toggle"
        style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%', minWidth: 0 }}
        aria-expanded={open}
        title={agent.activity ?? undefined}
        onClick={() => setOpen(!open)}
      >
        <Icon name={open ? 'chevron-down' : 'chevron-right'} />
        {live ? (
          <Working
            icon="repo-forked"
            status={agent.status ?? 'working'}
            since={agent.started_at ?? undefined}
            tokens={agent.tokens ?? undefined}
            label={label}
          />
        ) : (
          <>
            <Icon name="repo-forked" />
            <StatusDot status={agent.status === 'errored' ? 'errored' : agent.done ? 'ready' : 'ended'} />
            <span className="ellipsis">{label}</span>
          </>
        )}
      </button>
      <div className="collapse" data-open={open || undefined}>
        <div>
          {opened.current && (
            <>
              <div
                className="ellipsis"
                style={{ ...BUBBLE, color: 'var(--muted)', fontSize: 12 }}
                title={agent.cwd ?? undefined}
              >
                {params.join(' · ')}
              </div>
              <SubagentTranscript id={agent.id} folder={agent.cwd ?? folder} working={live} backend={backend} />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function SubagentTranscript({
  id,
  folder,
  working,
  backend,
}: {
  id: string
  folder: string | null
  working: boolean
  backend?: string
}) {
  const [error, setError] = useState('')
  const uncached = useQuery('sessions_transcripts', { session: id })?.length === 0
  useEffect(() => {
    if (uncached) run('sessions.transcript', { session: id }).catch((e: Error) => setError(e.message))
  }, [uncached])
  const messages = useQuery<Message>('sessions.transcript', { session: id, limit: 500 }) ?? []
  const children = useQuery<Subagent>('sessions_subagents', { parent: id }) ?? []
  const below = useMemo(() => {
    const byCall = new Map(children.map(a => [a.tool_id, a]))
    return (group: Message[]) => {
      const called = group.flatMap(m => (isCall(m) && byCall.get(m.tool_id)) || [])
      return (
        called.length > 0 && (
          <Subagents
            agents={called}
            memory={called[0].id}
            folder={folder}
            live={working && called.some(a => !a.done)}
            backend={backend}
          />
        )
      )
    }
  }, [children.map(a => `${a.id}:${a.tool_id}:${a.done}`).join(), folder, working, backend])
  const { items } = useTranscriptItems({ messages, folder, working, below, subagent: true })
  return (
    <>
      {error && <div style={INTERRUPTED}>{error}</div>}
      {items}
    </>
  )
}

/**
 * A chat's subagents: the ones still running, shown at its end, and the others by the tool call that started them.
 * Those already under way once `ready` show at once; only later ones animate.
 */
function useSubagents(id: string, session: Session | undefined, ready: boolean) {
  const agents = useQuery<Subagent>('sessions_subagents', { session: id })?.filter(a => !a.parent)
  const opened = useRef<Set<string>>(undefined)
  if (ready && agents) opened.current ??= new Set(agents.map(a => String(a.id)))
  const asking = (a: Subagent) => WAITING.includes(a.status ?? '') && !!session && WAITING.includes(session.status)
  const live = (agents ?? [])
    .filter(
      a =>
        !a.done && a.status !== 'errored' && (asking(a) || (session && (a.background ? session.live : busy(session)))),
    )
    .map(a => (asking(a) ? a : { ...a, status: null }))
  const liveIds = new Set(live.map(a => a.id))
  const finished = (agents ?? []).filter(a => a.tool_id && !liveIds.has(a.id))
  const finishedByCall = useMemo(
    () => new Map(finished.map(a => [a.tool_id, a])),
    [finished.map(a => `${a.id}:${a.tool_id}:${a.description}`).join()],
  )
  const folder = session?.cwd ?? null
  const backend = useBackends().find(b => b.name === session?.backend)
  const calledBelow = (group: Message[]) => {
    const called = group.flatMap(m => (isCall(m) && finishedByCall.get(m.tool_id)) || [])
    return (
      called.length > 0 && (
        <Subagents agents={called} memory={called[0].id} folder={folder} live={false} backend={backend?.label} />
      )
    )
  }
  const running = (
    <Subagents
      agents={live}
      memory={`${id}:live`}
      folder={folder}
      live
      backend={backend?.label}
      fresh={a => opened.current?.has(String(a.id)) === false}
    />
  )
  return { opened, live, finishedByCall, calledBelow, running, backend }
}

/** Subagents one per line, or behind a single toggle from four on. */
function Subagents({
  agents,
  memory,
  folder,
  live,
  backend,
  fresh = () => false,
}: {
  agents: Subagent[]
  memory: string
  folder: string | null
  live: boolean
  backend?: string
  fresh?: (agent: Subagent) => boolean
}) {
  const [open, setOpen] = useRemembered(`subagents:${memory}`, false)
  const rows = agents.map(a => (
    <SubagentItem key={a.id} agent={a} folder={folder} live={live} backend={backend} fresh={fresh(a)} />
  ))
  if (agents.length < 4) return <>{rows}</>
  const label = `${agents.length} subagents`
  const since = agents.map(a => a.started_at ?? '').sort()[0] || undefined
  return (
    <div className="thread subagent">
      <button
        type="button"
        className="ghost small thread-toggle"
        style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%', minWidth: 0 }}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name={open ? 'chevron-down' : 'chevron-right'} />
        {live ? (
          <Working
            icon="repo-forked"
            status={agents.find(a => a.status)?.status ?? 'working'}
            since={since}
            label={label}
          />
        ) : (
          <>
            <Icon name="repo-forked" /> {label}
          </>
        )}
      </button>
      <div className="collapse" data-open={open || undefined}>
        <div>{rows}</div>
      </div>
    </div>
  )
}

const Working = ({
  since,
  tokens = 0,
  label,
  icon,
  status,
}: {
  since?: string
  tokens?: number
  label?: string
  icon?: IconName
  status?: string
}) => {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = since ? Math.max(0, Math.round((now - Date.parse(since)) / 1000)) : 0
  const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, minWidth: 0 }}>
      {icon && (
        <span style={{ color: 'var(--muted)' }}>
          <Icon name={icon} />
        </span>
      )}
      {status ? (
        <StatusDot status={status} />
      ) : (
        <span className="typing">
          <i />
          <i />
          <i />
        </span>
      )}
      <span className="ellipsis" style={{ minWidth: 0, color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>
        {label && `${label} · `}
        {elapsed}
        {tokens > 0 && ` · ${tokens < 1000 ? tokens : `${(tokens / 1000).toFixed(1)}k`} tokens`}
      </span>
    </span>
  )
}
/** Claude Code logs each tool call (`→ Name input`) and result (`← output`) as a message of its own. */
const isTool = (m: Message) => !!m.tool_id
const isCall = (m: Message) => !!m.tool_name
const isSkill = (m: Message) => m.role === 'skill' || (m.role === 'user' && SKILL.test(m.text))
/** `fn` of a message, computed once per distinct text, as a working session re-renders its transcript on every new line. */
const byText = <T,>(fn: (m: Message) => T) => {
  const cache = new Map<string, T>()
  return (m: Message) => {
    if (!cache.has(m.text)) {
      if (cache.size > 5000) cache.clear()
      cache.set(m.text, fn(m))
    }
    return cache.get(m.text)!
  }
}
const DENIED = /^← (Permission for this \w+ was denied|The user doesn't want to proceed)/
/** Each call with the result answering it. */
const toolCalls = (group: Message[]) => {
  const results = new Map(group.filter(m => !isCall(m)).map(m => [m.tool_id, m]))
  return group.filter(isCall).map(call => [call, results.get(call.tool_id)] as [Message, Message | undefined])
}
const deniedTools = (group: Message[]) =>
  toolCalls(group).flatMap(([call, result]) =>
    result?.is_error && DENIED.test(result.text) ? [call.uuid, result.uuid] : [],
  )
const toolName = (call: Message) => call.tool_name?.split('__').pop()
const WRITES = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']
const toolInput = (call: Message) => call.text.slice(call.text.indexOf(' ', 2) + 1)
const inputOf = (call: Message) => {
  try {
    return JSON.parse(toolInput(call))
  } catch {
    return null
  }
}
const bashCommand = (call: Message): string => inputOf(call)?.command ?? toolInput(call)
const HEREDOC = /^([^\n]*?)<<-?\s*['"]?(\w+)['"]?([^\n]*)\n([\s\S]*?)\n\2(?=\n|$)/gm
const QUOTED = /'([^'\s<>|;&]+)'|'[^']*'|"((?:[^"\\\s<>|;&]|\\.)+)"|"(?:[^"\\]|\\.)*"/g
const SHELL_TARGETS = [
  /(?:^|[^>&0-9=-])>>?\s*(?!&)([^\s;&|)<>=][^\s;&|)<>]*)/g,
  /\btee\s+(?:-a\s+)?([^\s;&|)]+)/g,
  /\b(?:sed|perl)\s[^;&|\n]*?-\w*i\b[^;&|\n]*\s([^\s;&|]+)\s*(?=$|[;&|\n])/g,
]
const SCRATCH = /^(\/private)?\/tmp\/|^\/var\/folders\/|^\$\{?TMPDIR\b|^\$\{?CLAUDE_JOB_DIR\b|\/\.claude\/jobs\//
const SCRIPT_WRITE = /open\([^)]*['"][wa]\+?['"]|\.write_text\(|writeFileSync\(/
const SCRIPT_TARGET = /\b(?:(?:open|writeFileSync|Path)\(\s*|\w+\s*=\s*)['"]([\w.~\/-]*[/.][\w.~\/-]+)['"]/g
const READERS = ['cat', 'head', 'tail', 'nl', 'less', 'more', 'bat', 'sed']
/** A Bash command split into its shell text (heredoc bodies removed, with and without quoted strings) and heredocs. */
const parseBash = (command: string) => {
  const unquoted = command.replace(HEREDOC, '$1<<$2$3')
  const shell = unquoted.replace(QUOTED, '$1$2').replace(/\(\([^)]*\)\)/g, '')
  const cwd = shell.match(/^\s*cd\s+([^\s;&|]+)/)?.[1] ?? ''
  const scratch = (path: string) => SCRATCH.test(/^[/~$]/.test(path) ? path : `${cwd}/${path}`)
  const heredocs = [...command.matchAll(HEREDOC)].map(m => ({ opener: m[1] + m[3], body: m[4] }))
  const inline = [...command.matchAll(/\b(?:python3?|node)\s+-[ce]\s+(['"])([\s\S]*?)\1/g)].map(m => m[2])
  const scripts = [...heredocs.filter(h => !/\b(?:cat|tee)\b/.test(h.opener)).map(h => h.body), ...inline].join('\n')
  return { unquoted, shell, scratch, heredocs, scripts }
}
/** Heuristic: redirects, tee and in-place edits outside heredocs, and scripts opening files for writing. */
const bashTargets = (command: string) => {
  const { shell, scratch, scripts } = parseBash(command)
  const targets = SHELL_TARGETS.flatMap(re => [...shell.matchAll(re)].map(m => m[1])).filter(t => t !== '/dev/null')
  const scripted = SCRIPT_WRITE.test(scripts) ? [...scripts.matchAll(SCRIPT_TARGET)].map(m => m[1]) : []
  const paths = [...targets, ...scripted].filter(path => !scratch(path))
  return { write: paths.length > 0 || (SCRIPT_WRITE.test(scripts) && !scripted.length), paths }
}
/** Commands made only of `cd` and file readers (`cat`, `head`, `sed -n`…), with the files they read. */
const bashReads = (command: string) => {
  const segments = parseBash(command)
    .shell.split(/&&|\|\||[;|\n]/)
    .map(s => s.trim().split(/\s+/))
    .filter(s => s[0])
  const reading = segments.every(
    ([name, ...args]) => name === 'cd' || (READERS.includes(name) && !(name === 'sed' && !args.includes('-n'))),
  )
  const paths = segments
    .filter(([name]) => name !== 'cd')
    .flatMap(([, ...args]) => args.filter(arg => !/^-|[<>]|^\d/.test(arg) && /[./]/.test(arg)))
  return reading && paths.length ? paths : null
}
const callKind = byText(call => {
  const name = toolName(call)
  if (WRITES.includes(name ?? '')) return 'write'
  if (name === 'Read' || name === 'NotebookRead') return 'read'
  if (name !== 'Bash') return 'tool'
  const command = bashCommand(call)
  return bashTargets(command).write ? 'write' : bashReads(command) ? 'read' : 'tool'
})
/** Each tool call and its result, by uuid, as a write, a read or another call. */
const toolKinds = (group: Message[]) =>
  toolCalls(group).flatMap(([call, result]) => {
    const kind = callKind(call)
    return [[call.uuid, kind], ...(result ? [[result.uuid, kind]] : [])] as [string, string][]
  })
const toolPaths = byText(call =>
  toolName(call) !== 'Bash'
    ? [inputOf(call)?.file_path ?? inputOf(call)?.notebook_path ?? '?']
    : callKind(call) === 'read'
      ? (bashReads(bashCommand(call)) ?? [])
      : bashTargets(bashCommand(call)).paths,
)
const lines = (text: string, op: string) => (text ? text.split('\n').map(line => op + line) : [])
const diffLines = (before: string, after: string) => {
  const a = before.replace(/\n$/, '').split('\n')
  const b = after.replace(/\n$/, '').split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  return [
    ...a.slice(0, start).map(line => ' ' + line),
    ...a.slice(start, a.length - end).map(line => '-' + line),
    ...b.slice(start, b.length - end).map(line => '+' + line),
    ...a.slice(a.length - end).map(line => ' ' + line),
  ]
}
const hunks = (diffs: string[][]) => (diffs.length ? diffs.flatMap((d, i) => [...(i ? [' ⋯'] : []), ...d]) : null)
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', '\\': '\\', "'": "'", '"': '"', '\n': '' }
/** A Python string literal starting at `from`, ignoring leading whitespace. */
const readLiteral = (src: string, from: number) => {
  const open = src.slice(from).match(/^\s*(r?)('''|"""|'|")/)
  if (!open) return null
  let value = ''
  for (let i = from + open[0].length; i < src.length; i++) {
    if (src.startsWith(open[2], i)) return { value, end: i + open[2].length }
    if (src[i] === '\n' && open[2].length === 1) return null
    if (src[i] === '\\' && !open[1]) value += ESCAPES[src[++i]] ?? '\\' + src[i]
    else value += src[i]
  }
  return null
}
const SED_D = /(['"])\/((?:\\.|[^/])*)\/d\1/g
const ECHO = /\b(echo|printf)\s+(?:-\w+\s+)?(['"])((?:\\.|(?!\2).)*)\2\s*>>?\s*([^\s;&|]+)/g
const SED_S = /(['"])(?:[\d,$]+|\/[^/]*\/)?s([^\w\s\\])((?:\\.|(?!\2).)*?)\2((?:\\.|(?!\2).)*?)\2[gIp0-9]*\1/g
/** Best effort: `cat` heredocs, `echo`/`printf` redirects, `sed -i` substitutions and deletions, and Python replacements
 * of literals (`.replace`, helpers defined in the script, and pair lists). */
const bashDiff = (command: string) => {
  const { unquoted, scratch, heredocs } = parseBash(command)
  const echoes = [...unquoted.matchAll(ECHO)]
    .filter(m => !scratch(m[4]) && m[4] !== '/dev/null')
    .map(m => lines(m[1] === 'printf' ? m[3].replaceAll('\\n', '\n').replace(/\n$/, '') : m[3], '+'))
  const unescape = (text: string) =>
    text
      .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\([^\w\s])/g, '$1')
  const written = heredocs
    .filter(h => /\bcat\b/.test(h.opener) && !scratch(h.opener.match(/>>?\s*['"]?([^\s'";&|]+)/)?.[1] ?? '/tmp/'))
    .map(h => lines(h.body, '+'))
  const seds = unquoted
    .split('\n')
    .filter(line => /\b(?:sed|perl)\s[^\n]*-\w*i\b/.test(line))
    .flatMap(line => [
      ...[...line.matchAll(SED_S)].map(m => diffLines(unescape(m[3]), unescape(m[4]))),
      ...[...line.matchAll(SED_D)].map(m => ['-' + unescape(m[2])]),
    ])
  const replaces = heredocs
    .filter(h => /\bpython3?\b/.test(h.opener))
    .flatMap(({ body }) => {
      const variables = new Map(
        [...body.matchAll(/^(\w+)\s*=(?=\s*r?['"])/gm)].flatMap(m => {
          const literal = readLiteral(body, m.index! + m[0].length)
          return literal ? [[m[1], literal.value] as const] : []
        }),
      )
      const argument = (from: number) => {
        const name = body.slice(from).match(/^\s*(\w+)\s*(?=[,)])/)
        return name && variables.has(name[1])
          ? { value: variables.get(name[1])!, end: from + name[0].length }
          : readLiteral(body, from)
      }
      const pair = (from: number) => {
        const before = argument(from)
        const comma = before && body.slice(before.end).match(/^\s*,/)
        const after = before && comma && argument(before.end + comma[0].length)
        return after ? [diffLines(before.value, after.value)] : []
      }
      const helpers = [...body.matchAll(/^def (\w+)\(/gm)].map(m => m[1])
      const calls = helpers.length ? new RegExp(`(?:\\.replace|\\b(?:${helpers.join('|')}))\\(`, 'g') : /\.replace\(/g
      const tuples = /[[,(]\s*\((?=\s*r?['"])/g
      return [...body.matchAll(calls), ...body.matchAll(tuples)].flatMap(m => pair(m.index! + m[0].length))
    })
  return hunks([...written, ...echoes, ...seds, ...replaces])
}
/** Write inputs are logged in full, so they parse unless the transcript was cached before they were. */
const writeDiff = byText(call => {
  try {
    if (toolName(call) === 'Bash') return bashDiff(bashCommand(call))
    const input = JSON.parse(toolInput(call))
    if (input.edits)
      return hunks(
        input.edits.map((e: { old_string: string; new_string: string }) => diffLines(e.old_string, e.new_string)),
      )
    if ('old_string' in input) return diffLines(input.old_string, input.new_string)
    return lines(input.content ?? input.new_source ?? '', '+')
  } catch {
    return null
  }
})
const DENIED_MARK = <span style={{ color: 'var(--bad)', fontWeight: 700 }}>✗ </span>
const toolSummary = (group: Message[]) => {
  const names = group.filter(isCall).map(call => {
    const input = inputOf(call)
    if (input?.description) return input.description
    return toolName(call) === 'Skill' && input?.skill ? `Skill ${input.skill}` : toolName(call)
  })
  if (names.length === 0) return 'Tool results'
  return `${names.length} tool call${names.length === 1 ? '' : 's'} · ${[...new Set(names)].join(' · ')}`
}

/**
 * One session's latest messages, loaded on mount (`sessions.transcript`) and followed until archived: where the session
 * runs (a link that opens it there with `sessions.open`, desktop only), then its pending decision and a message box
 * pinned to the bottom. Without a session, a new chat.
 */
export default function Transcript({ session, slot }: CardProps<{ session?: string | null }>) {
  if (!session) return <NewChat />
  if (session.startsWith(NEW_CHAT)) return <NewChat key={session} scope={session.slice(NEW_CHAT.length)} />
  return <SessionTranscript key={session} id={session} slot={slot} />
}

type Run = { state: string; summary: string | null }
const contextLines = (l: ChatContext): string[] =>
  [l.text, ...(l.links ?? []).flatMap(contextLines).map(t => t.replace(/^/gm, '  '))].filter(Boolean)
const contextRefs = (l: ChatContext): string[] => [l.ref, ...(l.links ?? []).flatMap(contextRefs)]

/**
 * A blank chat: its first message starts a session (`sessions.start`) in the folder above the box (by default setting
 * `sessions.default_cwd`, else the most recent session's), and the chat board then follows that session.
 */
function NewChat({ scope: chatScope = '' }: { scope?: string }) {
  const client = useMobile() ? 'mobile' : 'desktop'
  const scope = chatScope ? `NewChat.${chatScope}.` : 'NewChat.'
  const [prompt, setPrompt] = useDraft(`${scope}prompt`)
  const [files, setFiles] = useDraft(`${scope}files`)
  const [stash, setStash] = useDraft(`${scope}stash`)
  const [pinned, setPinned] = useDraft(`${scope}cwd`)
  const [cwdRun, setCwdRun] = useDraft(`${scope}cwd_run`)
  const [model, setModel] = useDraft('NewChat.model')
  const [effort, setEffort] = useDraft('NewChat.effort')
  const [bypass, setBypass] = useDraft('NewChat.bypass')
  const [backendName, setBackend] = useDraft('NewChat.backend')
  const backends = useBackends()
  const backend = backends.find(b => b.name === backendName)
  const updating = useQuery<{ version: string }>('claude_updating')?.[0]
  const [linksDraft, setLinks] = useDraft(`${scope}links`)
  const links: ChatContext[] = linksDraft ? JSON.parse(linksDraft) : []
  const contexts = useRef<string[]>([])
  const [expanded, setExpanded] = useState(false)
  const fallback = useQuery<{ value: string }>('config_entries', { key: 'sessions.default_cwd' })?.[0]?.value
  const latest = useQuery<Session>('sessions.recent', { limit: 1, hidden: 0, agent: 0 })?.[0]?.cwd
  const cwd = pinned ? pinned.trim() : fallback || (latest ? short(latest) : '')
  const [runId, setRunId] = useState<string>()
  const [error, setError] = useState('')
  const started = useQuery<Run>('core_runs', { id: runId ?? '' })?.[0]
  const shortId = started?.state === 'success' ? started.summary?.match(/^started (\w+)/)?.[1] : undefined
  const session = useQuery<Session>('sessions_items', { short_id: shortId ?? '' })?.[0]
  const queued = !!runId && !started && !navigator.onLine
  const folderRun = useQuery<Run>('core_runs', { id: cwdRun })?.[0]
  const preparing = !!cwdRun && folderRun?.state !== 'success' && folderRun?.state !== 'failure'
  const [held, setHeld] = useState<{ prompt: string; files: Attachment[] }>()

  useEffect(() => {
    if (started?.state !== 'failure') return
    setError(started.summary ?? 'Could not start the chat')
    setRunId(undefined)
  }, [started?.state])

  useEffect(() => {
    if (!session && !queued) return
    setPrompt('')
    setFiles('')
    setPinned('')
    setLinks('')
    if (!session) return
    if (contexts.current.length)
      mutate('sessions.context_add', { session: session.id, refs: JSON.stringify(contexts.current) }).catch(
        console.error,
      )
    openChat(client, session.id).catch((e: Error) => setError(e.message))
  }, [session?.id, queued])

  useEffect(() => {
    if (!cwdRun || preparing) return
    setCwdRun('')
    if (folderRun?.state === 'failure') setError(`Could not prepare the folder: ${folderRun.summary ?? 'failed'}`)
    else if (held) start(held.prompt, held.files)
    setHeld(undefined)
  }, [cwdRun, preparing])

  const cancelDictation = useCancelDictation()
  useActions({ dictate: dictateHotkey, ...(cancelDictation && { cancel_dictation: cancelDictation }) })

  const dirty = !!(prompt || links.length || pinned)
  const fields = {
    prompt: [prompt, setPrompt, ''],
    files: [files, setFiles, ''],
    links: [linksDraft, setLinks, ''],
    cwd: [pinned, setPinned, ''],
  } as const
  const clear = () => {
    setStash(JSON.stringify(Object.fromEntries(Object.entries(fields).map(([key, [value]]) => [key, value]))))
    Object.values(fields).forEach(([, set, initial]) => set(initial))
  }
  const restore = () => {
    const saved = JSON.parse(stash)
    Object.entries(fields).forEach(([key, [, set]]) => set(saved[key] ?? ''))
    setStash('')
  }

  const start = (prompt: string, files: Attachment[]) => {
    if (!prompt || runId) return
    if (preparing) return setHeld({ prompt, files })
    setError('')
    contexts.current = links.flatMap(contextRefs)
    const lines = links.flatMap(contextLines)
    const full = lines.length ? `## Links\n${lines.join('\n')}\n\n${prompt}` : prompt
    run('sessions.start', {
      ...withAttachments('prompt', full, files),
      cwd: cwd.trim() || '~/Documents',
      model: model || 'opus',
      ...(effort && { effort }),
      ...(backend && { backend: backend.name }),
      ...(bypass && { permission_mode: 'bypassPermissions' }),
      origin: 'me',
    }).then(setRunId, (e: Error) => setError(e.message))
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
        flex: 1,
        minHeight: 0,
        background: 'var(--panel)',
      }}
    >
      <div className="board-header single-line">
        <span style={{ flex: 1, alignSelf: 'center', fontWeight: 600 }}>
          {scope && links[0] ? `New chat · ${links[0].label}` : 'New chat'}
        </span>
        {dirty ? (
          <button
            type="button"
            className="ghost icon"
            title="Clear the message, files, links and folder (Esc)"
            aria-label="Clear"
            onMouseDown={e => e.preventDefault()}
            onClick={clear}
          >
            ✕
          </button>
        ) : (
          <button
            type="button"
            className="ghost icon"
            title="Restore the cleared message, files, links and folder"
            aria-label="Restore"
            style={stash ? undefined : { visibility: 'hidden' }}
            onMouseDown={e => e.preventDefault()}
            onClick={restore}
          >
            <Icon name="undo" />
          </button>
        )}
      </div>
      <div style={{ flex: 1 }} />
      {error && <div style={{ ...BUBBLE, color: 'var(--bad)' }}>{error}</div>}
      {queued && <div className="empty">Queued: the chat appears in the sidebar once it starts</div>}
      {preparing && (
        <div className="empty">
          {held ? 'Sends once the folder is ready…' : 'Preparing the folder: sending waits for it…'}
        </div>
      )}
      <div className="composer-footer">
        {!backend && <LoginWarning />}
        {updating && (
          <div className="update-notice" role="status">
            <Spinner />
            <span>Claude is updating to {updating.version}. You can still start a chat.</span>
          </div>
        )}
        <GridTiles grid="new-chat" props={{ scope }} id="new-chat" />
        {links.length > 0 && (
          <div className="todo-chips" style={{ marginBottom: 6 }}>
            {links.map(l => {
              const children = l.links ?? []
              const chip = (c: ChatContext, remove: () => void) => (
                <span key={c.ref} className="badge" title={c.ref}>
                  {c === l && children.length > 0 ? (
                    <button
                      style={{ padding: 0, opacity: 1, font: 'inherit' }}
                      title={expanded ? 'Hide its links' : 'Show its links'}
                      aria-expanded={expanded}
                      onClick={() => setExpanded(!expanded)}
                    >
                      {clip(c.label, 32)} {expanded ? '▾' : `▸ ${children.length}`}
                    </button>
                  ) : (
                    <Ref ref={c.ref} label={c.label} context="badge" />
                  )}
                  <button title="Leave out of the message" onClick={remove}>
                    ×
                  </button>
                </span>
              )
              return [
                chip(l, () => setLinks(JSON.stringify(links.filter(o => o.ref !== l.ref)))),
                ...(expanded
                  ? children.map(c =>
                      chip(c, () =>
                        setLinks(
                          JSON.stringify(
                            links.map(o => (o === l ? { ...o, links: children.filter(x => x.ref !== c.ref) } : o)),
                          ),
                        ),
                      ),
                    )
                  : []),
              ]
            })}
          </div>
        )}
        <div className="chat-options">
          {backends.length > 0 && (
            <button
              title={`Runs the chat with ${backend?.command ?? 'claude'}: click for the next backend`}
              className="backend-toggle"
              style={{ color: backend && 'color-mix(in srgb, var(--info) 55%, var(--fg))' }}
              onMouseDown={e => e.preventDefault()}
              onClick={() => {
                const next = backends[backends.findIndex(b => b === backend) + 1]
                setBackend(next?.name ?? '')
                if (next?.excluded.includes(model || 'opus')) setModel('opus')
              }}
            >
              {[{ name: '', label: 'Claude' }, ...backends].map(b => (
                <span key={b.name} data-active={b.name === (backend?.name ?? '') || undefined}>
                  {b.label}
                </span>
              ))}
            </button>
          )}
          <ModelSelect value={model || 'opus'} onChange={setModel} excluded={backend?.excluded} />
          <EffortSelect model={model || 'opus'} value={effort} onChange={setEffort} />
          <label className="bypass-toggle" title="Bypass permissions">
            <input
              type="checkbox"
              aria-label="Bypass permissions"
              checked={!!bypass}
              onChange={e => setBypass(e.target.checked ? '1' : '')}
            />
          </label>
          <FolderPicker
            value={cwd}
            onChange={next => setPinned(next || ' ')}
            placeholder="~/Documents"
            aria-label="Folder"
          />
        </div>
        <div className="composer-row">
          <MessageBox
            draft={`${scope}prompt`}
            files={`${scope}files`}
            placeholder="Ask Claude"
            onSend={start}
            onError={setError}
            button={(runId && !queued) || held ? <Spinner /> : undefined}
            onKeyDown={e => {
              if (e.key !== 'Escape' || !dirty) return
              e.preventDefault()
              clear()
            }}
          />
        </div>
      </div>
    </div>
  )
}

const EFFORTS: Record<string, string> = { low: 'Low', medium: 'Med', high: 'High', xhigh: 'XH', max: 'Max' }

/** The new chat's thinking level, showing the model's default (modelSettings in Claude's settings) until another is picked. */
function EffortSelect({
  model,
  value,
  onChange,
}: {
  model: string
  value: string
  onChange: (effort: string) => void
}) {
  const defaults = useQuery<{ model: string; effort: string }>('sessions_model_efforts')
  useEffect(() => {
    if (defaults?.length === 0) run('sessions.efforts', {}).catch(console.error)
  }, [defaults?.length])
  const fallback = defaults?.find(d => d.model.includes(model))?.effort ?? ''
  const shown = value || fallback
  return (
    <select
      className="effort-select"
      aria-label="Thinking level"
      title={`Thinking: ${shown || 'model default'}${value ? '' : ' (model default)'}`}
      value={shown}
      onChange={e => onChange(e.target.value === fallback ? '' : e.target.value)}
    >
      {!shown && <option value="">Default</option>}
      {Object.entries(EFFORTS).map(([key, label]) => (
        <option key={key} value={key}>
          {label}
        </option>
      ))}
    </select>
  )
}

const PERMISSION_MODES: Record<string, string> = {
  default: 'Ask permissions',
  acceptEdits: 'Accept edits',
  plan: 'Plan mode',
  dontAsk: "Don't ask",
  bypassPermissions: 'Bypass permissions',
}

/** A running chat's permission mode when it isn't auto: a click switches it to auto if Switchboard holds the chat. */
function PermissionMode({ session, onError }: { session: Session; onError: (message: string) => void }) {
  const [runId, setRunId] = useState('')
  const switching = useQuery<Run>('core_runs', { id: runId })?.[0]
  useEffect(() => {
    if (switching?.state === 'failure') onError(switching.summary ?? 'Could not switch to auto mode')
  }, [switching?.state])
  const mode = session.permission_mode
  if (!mode || mode === 'auto') return null
  const held = session.host === 'switchboard'
  return (
    <>
      <button
        className="badge"
        style={{ color: 'var(--warn)' }}
        title={held ? 'Switch to auto mode' : `Permission mode: change it in ${hostName(session)}`}
        disabled={!held || ['queued', 'running'].includes(switching?.state ?? '')}
        onClick={() =>
          run('sessions.auto-mode', { session: session.id }).then(setRunId, (e: Error) => onError(e.message))
        }
      >
        {PERMISSION_MODES[mode] ?? mode}
      </button>{' '}
      ·{' '}
    </>
  )
}

const PAGE = 200
const FIRST_PAGE = 100
const PREFETCH_SCREENS = 1
const AWAY_FROM_END = 300
const FOLLOW_WITHIN = 48
/** Where each chat left off, by the message at the bottom of the view, so reopening it scrolls back there. */
const scrolls = new Map<string, { uuid: string; top: number; limit: number }>()
const DRAW_BATCH = 20
/** How long a chat is open, or done with a turn, before its diffs are read ahead of the Diff tab opening. */
const READ_DIFF_AFTER = 500
const DRAW_PAUSE = 150

/**
 * A transcript's messages as rendered items: tool calls grouped into reads, writes and other runs, the newest grown in.
 * `below` renders under an item, given its messages; `onEdit` adds an edit button to user messages after the first.
 */
function useTranscriptItems({
  messages,
  folder,
  working,
  onEdit,
  onRunCode,
  below,
  subagent,
}: {
  messages: Message[]
  folder: string | null
  working: boolean
  subagent?: boolean
  onEdit?: (message: Message) => void
  onRunCode?: (code: string) => void
  below?: (messages: Message[]) => ReactNode
}) {
  const mobile = useMobile()
  const callbacks = useRef({ onEdit, onRunCode })
  callbacks.current = { onEdit, onRunCode }
  const editable = !!onEdit
  const runnable = !!onRunCode
  const firstPrompt = messages.find(m => m.role === 'user')?.uuid
  const { denied, kinds, shownGroups } = useMemo(() => {
    const groups = messages.reduce<(Message | Message[])[]>((all, m) => {
      const last = all.at(-1)
      if (Array.isArray(last) && (isTool(m) || (isSkill(m) && last.some(c => toolName(c) === 'Skill')))) last.push(m)
      else if (!isTool(m)) all.push(m)
      else all.push([m])
      return all
    }, [])
    const denied = new Set(groups.flatMap(group => (Array.isArray(group) ? deniedTools(group) : [])))
    const kinds = new Map(groups.flatMap(group => (Array.isArray(group) ? toolKinds(group) : [])))
    const kind = (m: Message) => `${denied.has(m.uuid)}:${kinds.get(m.uuid) ?? 'tool'}`
    const callOf = new Map(
      groups.flatMap(group =>
        Array.isArray(group) ? toolCalls(group).flatMap(([call, result]) => (result ? [[result.uuid, call]] : [])) : [],
      ),
    )
    const shownGroups = groups.flatMap<Message | Message[]>(group =>
      Array.isArray(group)
        ? group.reduce<Message[][]>((runs, m) => {
            const run = runs.at(-1)
            const call = callOf.get(m.uuid)
            const callRun = call && runs.find(r => r.includes(call))
            if (callRun) callRun.push(m)
            else if (run && kind(run[0]) === kind(m)) run.push(m)
            else runs.push([m])
            return runs
          }, [])
        : [group],
    )
    return { denied, kinds, shownGroups }
  }, [messages])
  const cwd = folder ? tilde(folder) : undefined
  const cwdPrefix = cwd && `${cwd}/`
  const shortPaths = (calls: Message[]) =>
    [
      ...new Set(
        calls
          .flatMap(toolPaths)
          .map(tilde)
          .map(p => (cwdPrefix && p.startsWith(cwdPrefix) ? p.slice(cwdPrefix.length) : p)),
      ),
    ].join(', ')
  const newest = shownGroups.at(-1)
  const newestKey = newest && (Array.isArray(newest) ? newest[0].uuid : newest.uuid)
  const shownKeys = useRef<Set<string> | undefined>(undefined)
  const grown = useRef(new Set<string>())
  if (
    newestKey &&
    shownKeys.current &&
    !shownKeys.current.has(newestKey) &&
    (Array.isArray(newest) || newest.role !== 'user')
  )
    grown.current.add(newestKey)
  useEffect(() => {
    if (messages.length) shownKeys.current = new Set(shownGroups.map(g => (Array.isArray(g) ? g[0].uuid : g.uuid)))
  }, [shownGroups])
  const newestGroup = shownGroups.at(-1)
  const blockedOn =
    working && Array.isArray(newestGroup) && toolCalls(newestGroup).some(([, result]) => !result)
      ? newestGroup[0].uuid
      : undefined
  // A message never changes, so a group with the same members renders the same element, which React then skips.
  const reused = useMemo(
    () => ({ elements: new Map<string, ReactNode>() }),
    [cwd, editable, runnable, firstPrompt, mobile, below, subagent],
  )
  const items = useMemo(() => {
    const runCode = runnable ? (code: string) => callbacks.current.onRunCode?.(code) : undefined
    const elements = new Map<string, ReactNode>()
    const built = shownGroups.map(group => {
      const uuid = Array.isArray(group) ? group[0].uuid : group.uuid
      const members = Array.isArray(group) ? `${group.length}:${group.at(-1)!.uuid}` : ''
      const key = `${uuid}:${members}:${uuid === blockedOn}:${grown.current.has(uuid)}`
      const kept = reused.elements.get(key)
      if (kept) {
        elements.set(key, kept)
        return kept
      }
      const groupKind = Array.isArray(group) && kinds.get(uuid)
      const calls = Array.isArray(group) ? group.filter(isCall) : []
      const count = (noun: string) => `${calls.length} ${noun}${calls.length === 1 ? '' : 's'}`
      const dots = uuid === blockedOn && (
        <span
          className="spinner"
          style={{
            boxSizing: 'border-box',
            width: '0.9em',
            height: '0.9em',
            margin: '0 0 0 6px',
            borderWidth: 1.5,
            borderColor: 'color-mix(in srgb, currentColor 25%, transparent)',
            borderTopColor: 'currentColor',
            verticalAlign: '-0.1em',
          }}
        />
      )
      const element = (
        <div
          key={uuid}
          data-uuid={uuid}
          className={
            !grown.current.has(uuid)
              ? 'transcript-item'
              : Array.isArray(group)
                ? 'transcript-item fade-in'
                : group.role === 'assistant'
                  ? 'transcript-item grow slow'
                  : 'transcript-item grow'
          }
          onAnimationEnd={e =>
            e.target === e.currentTarget && e.currentTarget.classList.remove('grow', 'slow', 'fade-in')
          }
        >
          {Array.isArray(group) && groupKind === 'read' ? (
            <div style={{ ...BUBBLE, color: 'var(--muted)', fontSize: 12 }}>
              {denied.has(uuid) && DENIED_MARK}
              {count('read')} · {shortPaths(calls)}
              {dots}
            </div>
          ) : Array.isArray(group) && groupKind === 'write' ? (
            <details style={BUBBLE}>
              <summary style={SUMMARY}>
                {denied.has(uuid) && DENIED_MARK}
                {count('write')}
                {shortPaths(calls) && ` · ${shortPaths(calls)}`}
                {dots}
              </summary>
              {group.map(m => {
                const diff = isCall(m) && writeDiff(m)
                if (!isCall(m) && !denied.has(m.uuid) && !m.is_error) return null
                return diff ? (
                  <div key={m.uuid}>
                    <div style={TOOL_LINE}>{shortPaths([m])}</div>
                    <div className="diff">
                      {diff.map((line, i) => (
                        <div key={i} data-op={line[0]}>
                          {line}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div key={m.uuid} style={TOOL_LINE}>
                    {toolName(m) === 'Bash' ? `$ ${bashCommand(m)}` : m.text}
                  </div>
                )
              })}
            </details>
          ) : Array.isArray(group) ? (
            <details style={BUBBLE}>
              <summary style={SUMMARY}>
                {denied.has(uuid) && DENIED_MARK}
                {toolSummary(group)}
                {dots}
              </summary>
              {group.map(m => (
                <div key={m.uuid} style={TOOL_LINE}>
                  {denied.has(m.uuid) && isCall(m) && DENIED_MARK}
                  {m.text}
                </div>
              ))}
            </details>
          ) : group.role === 'subagent' || group.role === 'peer' || group.role === 'wakeup' || group.role === 'idle' ? (
            <details style={BUBBLE}>
              <summary style={SUMMARY}>
                {
                  {
                    subagent: 'Subagent returned',
                    peer: 'Message from another agent',
                    wakeup: 'Scheduled wakeup',
                    idle: 'Session went idle',
                  }[group.role]
                }
              </summary>
              <div
                className="message"
                onClick={e => copyCode(e, group.text)}
                dangerouslySetInnerHTML={{ __html: renderMarkdown(group.text) }}
              />
            </details>
          ) : group.role === 'notification' ? (
            <details style={BUBBLE}>
              <summary style={SUMMARY}>Background command finished</summary>
              <div style={TOOL_LINE}>{group.text}</div>
            </details>
          ) : group.role === 'thinking' && group.text.includes('\n\n') ? (
            <details style={THOUGHT}>
              <summary style={{ cursor: 'pointer' }}>
                {parseInt(group.text) ? `Thought for ${parseInt(group.text)} tokens` : 'Thought'}
              </summary>
              <div
                className="message"
                style={{ fontStyle: 'normal' }}
                onClick={e => copyCode(e, group.text)}
                dangerouslySetInnerHTML={{ __html: renderMarkdown(group.text.slice(group.text.indexOf('\n\n') + 2)) }}
              />
            </details>
          ) : group.role === 'thinking' ? (
            <div style={THOUGHT}>{Number(group.text) ? `Thought for ${group.text} tokens` : 'Thought'}</div>
          ) : group.role === 'interrupted' ? (
            <div style={INTERRUPTED}>Request interrupted by user</div>
          ) : group.role === 'compact' ? (
            <details style={COMPACT}>
              <summary style={{ cursor: 'pointer', color: '#a78bfa', fontSize: 12 }}>Context compacted</summary>
              <div
                className="message"
                onClick={e => copyCode(e, group.text)}
                dangerouslySetInnerHTML={{ __html: renderMarkdown(group.text) }}
              />
            </details>
          ) : group.role === 'command' ? (
            <details style={BUBBLE}>
              <summary style={SUMMARY}>Command output</summary>
              <div style={TOOL_LINE}>{group.text}</div>
            </details>
          ) : isSkill(group) ? (
            <details style={BUBBLE}>
              <summary style={SUMMARY}>
                Skill loaded{SKILL.test(group.text) && ` · ${group.text.match(SKILL)![1]}`}
              </summary>
              <div style={TOOL_LINE}>{group.text}</div>
            </details>
          ) : (
            <Bubble
              role={group.role}
              author={subagent ? (group.role === 'user' ? 'Agent' : 'Subagent') : undefined}
              label={`${new Date(group.at).toLocaleTimeString()}${group.tokens ? ` · ${Math.round(group.tokens / 1000)}k` : ''}`}
              text={group.text}
              uuid={group.uuid}
              onRunCode={mobile ? undefined : runCode}
              action={
                group.role === 'user' &&
                editable &&
                group.uuid !== firstPrompt && (
                  <button
                    type="button"
                    className="ghost icon small"
                    title="Edit this message, dropping it and everything after it (Esc in the message box cancels)"
                    aria-label="Edit"
                    onClick={() => callbacks.current.onEdit?.(group)}
                  >
                    <Icon name="pencil" />
                  </button>
                )
              }
            />
          )}
          {below?.(Array.isArray(group) ? group : [group])}
        </div>
      )
      elements.set(key, element)
      return element
    })
    reused.elements = elements
    return built
  }, [shownGroups, denied, kinds, blockedOn, reused])
  return { items, blockedOn }
}

/**
 * Preview tabs (`sessions_previews`, and per client `sessions_preview_state`): `terminal`, `diff` or `doc:<path>` (a Markdown, .txt or image file, or an unsent image), and those closed, latest
 * last. On phones, `shown` false shows the chat.
 */
type PreviewState = { tabs: string[]; active?: string; shown: boolean; closed: string[] }

function SessionTranscript({ id, slot }: { id: string; slot?: string }) {
  const row = useQuery<Session>('sessions_items', { id })?.[0]
  const loading = !row
  const session: Session = row ?? {
    id,
    title: '',
    status: '',
    cwd: null,
    host: null,
    kind: null,
    short_id: null,
    live: 0,
    last_message: null,
    last_prompt: null,
    decision: null,
    updated: '',
    hidden: 0,
  }
  const [limit, setLimit] = useState(() => scrolls.get(id)?.limit ?? FIRST_PAGE)
  const [away, setAway] = useState(false)
  const limitRef = useRef(limit)
  limitRef.current = limit
  const rows = useQuery<Message>('sessions.transcript', { session: id, limit })
  const loaded = useRef<Message[]>([])
  if (rows) loaded.current = rows
  const messages = loaded.current
  const reactions = useReactions(id, messages)
  const { opened, live, finishedByCall, calledBelow, running, backend } = useSubagents(id, session, !!(row && rows))
  const [error, setError] = useState('')
  const [searching, setSearching] = useState(false)
  const mobile = useMobile()
  const client = mobile ? 'mobile' : 'desktop'
  const previewRows = useQuery<{ tab: string; opened_at: number; closed_at: number | null }>('sessions_previews', {
    session: id,
  })
  const previewStates = useQuery<{ active: string | null; shown: number }>('sessions_preview_state', {
    session: id,
    client,
  })
  const previewState = previewStates?.[0]
  const preview: PreviewState = {
    tabs: (previewRows ?? [])
      .filter(r => r.closed_at == null)
      .sort((a, b) => a.opened_at - b.opened_at)
      .map(r => r.tab),
    closed: (previewRows ?? [])
      .filter(r => r.closed_at != null)
      .sort((a, b) => a.closed_at! - b.closed_at!)
      .map(r => r.tab),
    active: previewState?.active ?? undefined,
    shown: !!previewState?.shown,
  }
  const openTab = (tab: string) => mutate('sessions.preview_open', { session: id, client, tab }).catch(fail)
  const previewOpen = preview.shown && preview.tabs.length > 0
  const showPreview = (shown: boolean) =>
    mutate('sessions.preview_show', { session: id, client, shown: shown ? 1 : 0 }).catch(fail)
  const watching = !!useQuery('sessions_watches', { session: id })?.length
  const scroller = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const find = () => {
    setSearching(true)
    setLimit(current => Math.max(current, PAGE))
    requestAnimationFrame(() => card.current?.querySelector<HTMLInputElement>('.find-bar input')?.select())
  }
  const working = busy(session)
  const diffOpen = previewOpen && preview.active === 'diff'
  useEffect(() => {
    if (loading || working || diffOpen) return
    const timer = setTimeout(() => run('diffs.refresh', { session: id }).catch(console.error), READ_DIFF_AFTER)
    return () => clearTimeout(timer)
  }, [id, loading, working, diffOpen])
  useExpose({ session: id })
  const hasMessages = messages.length > 0
  useEffect(() => {
    const el = scroller.current
    const list = el?.firstElementChild
    if (!el || !list) return
    let anchor: { node: Element; top: number } | undefined
    let adjusted: number | undefined
    let stuck = el.scrollTop > -FOLLOW_WITHIN
    const pin = () => {
      if (el.scrollTop === adjusted) return
      adjusted = undefined
      stuck = el.scrollTop > -FOLLOW_WITHIN
      const bottom = el.getBoundingClientRect().bottom
      anchor = undefined
      for (let node = list.lastElementChild; node; node = node.previousElementSibling) {
        const top = node.getBoundingClientRect().top
        if (top < bottom) return void (anchor = { node, top })
      }
    }
    const follow = new ResizeObserver(() => {
      if (!stuck && anchor?.node.isConnected) {
        el.scrollTop += anchor.node.getBoundingClientRect().top - anchor.top
        adjusted = el.scrollTop
        return
      }
      if (stuck && el.scrollTop < 0) el.scrollTop = 0
      adjusted = undefined
      pin()
    })
    el.addEventListener('scroll', pin, { passive: true })
    follow.observe(list)
    return () => {
      el.removeEventListener('scroll', pin)
      follow.disconnect()
    }
  }, [hasMessages])
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !hasMessages) return
    const saved = scrolls.get(id)
    const node = saved && el.querySelector(`.transcript-item[data-uuid="${CSS.escape(saved.uuid)}"]`)
    if (saved && node) el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.top
    return () => {
      if (el.scrollTop > -FOLLOW_WITHIN) return void scrolls.delete(id)
      const { top, bottom } = el.getBoundingClientRect()
      const items = [...el.querySelectorAll<HTMLElement>('.transcript-item[data-uuid]')]
      const last = items.findLast(item => item.getBoundingClientRect().top < bottom)
      if (last)
        scrolls.set(id, {
          uuid: last.dataset.uuid!,
          top: last.getBoundingClientRect().top - top,
          limit: limitRef.current,
        })
    }
  }, [hasMessages])
  const drawer = useRef<IntersectionObserver>(undefined)
  useEffect(() => {
    const draw = new IntersectionObserver(
      seen =>
        seen.forEach(e => {
          if (!e.isIntersecting) return
          e.target.setAttribute('data-near', '')
          draw.unobserve(e.target)
        }),
      { root: scroller.current, rootMargin: '200% 0px' },
    )
    drawer.current = draw
    return () => draw.disconnect()
  }, [])
  const sending = useSending(id, messages)
  const compacting = sending.find(isCompact)

  useEffect(() => {
    if (!loading) mutate('sessions.seen', { session: id }).catch(console.error)
  }, [id, loading, session.unread])

  const uncached = useQuery('sessions_transcripts', { session: id })?.length === 0
  useEffect(() => {
    if (uncached) run('sessions.transcript', { session: id }).catch((e: Error) => setError(e.message))
  }, [id, uncached])

  const threadRows = useQuery<ThreadRow>('sessions.threads', { session: id })
  const knownThreads = useRef<{ session: string; ids: Set<string> }>(undefined)
  if (threadRows && knownThreads.current?.session !== id)
    knownThreads.current = { session: id, ids: new Set(threadRows.map(t => t.thread)) }
  const threads = useMemo(() => Map.groupBy(threadRows ?? [], t => t.fork_uuid), [threadRows])
  const terminal = useRef((_code: string) => {})
  const below = useMemo(
    () => (group: Message[]) => (
      <>
        {group.flatMap(m =>
          [...Map.groupBy(threads.get(m.uuid) ?? [], t => t.thread)].map(([thread, rows]) => (
            <Thread
              key={thread}
              id={thread}
              rows={rows}
              open={!knownThreads.current?.ids.has(thread)}
              onRunCode={code => terminal.current(code)}
              onError={setError}
            />
          )),
        )}
        {calledBelow(group)}
      </>
    ),
    [threads, finishedByCall, session.cwd, backend?.label],
  )

  const editable = canEdit(session)
  const { items, blockedOn } = useTranscriptItems({
    messages,
    folder: session.cwd,
    working,
    onEdit: editable ? m => edit(m) : undefined,
    onRunCode: code => openTerminal(code),
    below,
  })
  const cwd = session.cwd ? tilde(session.cwd) : undefined
  const last = messages.at(-1)
  const typing = working && !compacting && !blockedOn && !(last?.role === 'assistant' && !isTool(last))
  const { lastVisible, spent } = turnProgress(messages)
  const tokens = messages.findLast(m => m.tokens)?.tokens
  const decision = session.decision && WAITING.includes(session.status) ? JSON.parse(session.decision) : null
  const fail = (e: Error) => setError(e.message)
  const folder = session.cwd ? short(session.cwd) : ''
  const model = (session.model ?? messages.findLast(m => m.model)?.model)?.match(/opus|sonnet|haiku|fable/)?.[0]
  const archive = useArchive(client)
  const edit = (message: Message) =>
    editMessage(session, message, live.length, () =>
      card.current?.querySelector<HTMLTextAreaElement>('.composer-footer textarea'),
    ).catch(fail)
  const terminalName = `chat-${id.slice(0, 8)}`
  const terminalProps = useMemo(() => ({ name: terminalName }), [terminalName])
  const openTerminal = (command = '') => {
    run('term.open', { name: terminalName, cwd: session.cwd ?? '', chat: id, command }).catch(fail)
    openTab('terminal')
    if (!mobile)
      requestAnimationFrame(() => card.current?.querySelector<HTMLElement>('.preview .xterm-helper-textarea')?.focus())
  }
  terminal.current = openTerminal
  const closePreviewTab = (tab: string) => {
    if (tab === 'terminal') run('term.close', { name: terminalName }).catch(fail)
    mutate('sessions.preview_close', { session: id, tab }).catch(fail)
  }
  const cancelDictation = useCancelDictation()
  const stop = canStop(session) ? () => stopChat(session, live.length).catch(fail) : undefined
  useActions({
    find,
    ...(stop && { stop }),
    quote: () => quoteSelection(card.current),
    diff: () => openTab('diff'),
    dictate: dictateHotkey,
    ...(cancelDictation && { cancel_dictation: cancelDictation }),
    reopen_tab: () => {
      const reopen = preview.closed.at(-1)
      if (reopen === 'terminal') openTerminal()
      else if (reopen) openTab(reopen)
    },
    close_tab: () =>
      previewOpen
        ? closePreviewTab(preview.tabs.includes(preview.active ?? '') ? preview.active! : preview.tabs.at(-1)!)
        : archive(id, true).catch(fail),
  })
  useEffect(() => {
    const element = card.current
    if (!element) return
    const onOpenDoc = (e: Event) => {
      e.preventDefault()
      openTab(`doc:${tilde((e as CustomEvent<string>).detail)}`)
    }
    element.addEventListener('open-doc', onOpenDoc)
    return () => element.removeEventListener('open-doc', onOpenDoc)
  }, [])
  useQuotes(card, id, '.composer-footer textarea')
  const scrolledAt = useRef(0)
  useEffect(() => {
    const undrawn = [...(scroller.current?.querySelectorAll('.transcript-item:not([data-near])') ?? [])]
    undrawn.forEach(el => drawer.current?.observe(el))
    let timer: ReturnType<typeof setTimeout>
    const drawBatch = () => {
      if (Date.now() - scrolledAt.current > DRAW_PAUSE)
        undrawn.splice(-DRAW_BATCH).forEach(el => el.setAttribute('data-near', ''))
      if (undrawn.length) timer = setTimeout(drawBatch, DRAW_PAUSE / 3)
    }
    timer = setTimeout(drawBatch, DRAW_PAUSE)
    return () => clearTimeout(timer)
  }, [items])
  const panel = useQuery<{ html: string; data: string; error: string }>('sessions_panels', { session: id })?.[0]
  const [panelOpen, setPanelOpen] = useRemembered(`panel:${id}`, true)
  const chips = <GridTiles grid="chat" props={{ session: id }} id="chat" />
  return (
    <Reactions.Provider value={reactions}>
      <div
        ref={card}
        className="quote-target"
        data-cwd={cwd}
        style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, background: 'var(--panel)' }}
      >
        <div className="board-header">
          <div style={{ flex: '1 1 200px', minWidth: 0 }}>
            <input
              key={session.title}
              defaultValue={session.title}
              placeholder={loading ? undefined : 'Title (empty restores the default)'}
              aria-label="Session title"
              title="Rename"
              className="inline-edit ellipsis"
              style={{ display: 'block', width: '100%', fontWeight: 600 }}
              onKeyDown={e => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  e.currentTarget.value = session.title
                  e.currentTarget.blur()
                }
              }}
              onBlur={e => {
                if (e.currentTarget.value.trim() !== session.title)
                  mutate('sessions.rename', { id, title: e.currentTarget.value }).catch(fail)
              }}
            />
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
              <div
                className="ellipsis"
                style={{ minWidth: 0, color: 'var(--muted)', fontSize: 12, visibility: loading ? 'hidden' : undefined }}
                title={session.cwd ?? undefined}
              >
                {!['switchboard', 'dev.switchboard.app'].includes(session.host ?? '') && (
                  <>
                    {mobile ? (
                      hostName(session)
                    ) : (
                      <a
                        href="#"
                        title={session.kind === 'background' ? 'Open in a terminal' : `Open in ${hostName(session)}`}
                        onClick={e => {
                          e.preventDefault()
                          run('sessions.open', { session: id }).catch(fail)
                        }}
                      >
                        {hostName(session)}
                      </a>
                    )}{' '}
                    ·{' '}
                  </>
                )}
                {backend && (
                  <>
                    <span title={`Runs with ${backend.command}`}>{backend.label}</span> ·{' '}
                  </>
                )}
                <PermissionMode session={session} onError={setError} />
                <input
                  key={folder}
                  defaultValue={folder}
                  placeholder="No folder"
                  aria-label="Session folder"
                  disabled={!editable}
                  title={
                    !editable
                      ? 'Close the session to change its folder'
                      : 'Change folder: the session resumes there on its next message'
                  }
                  className="inline-edit"
                  onKeyDown={e => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key === 'Escape') {
                      e.stopPropagation()
                      e.currentTarget.value = folder
                      e.currentTarget.blur()
                    }
                  }}
                  onBlur={e => {
                    const cwd = e.currentTarget.value.trim()
                    if (cwd && cwd !== folder) run('sessions.move', { session: id, cwd }).catch(fail)
                    else e.currentTarget.value = folder
                  }}
                />{' '}
                ·{' '}
                <ModelSelect
                  className="inline-edit"
                  value={model}
                  disabled={!editable}
                  excluded={backend?.excluded}
                  onChange={next => mutate('sessions.model_set', { session: id, model: next }).catch(fail)}
                />
                {tokens ? ` · ${Math.round(tokens / 1000)}k` : ''}
              </div>
              {mobile && chips}
            </div>
          </div>
          {!mobile && chips}
          <Actions
            actions={[
              !loading &&
                preview.tabs.length > 0 && {
                  label: previewOpen ? 'Hide preview' : 'Show preview',
                  text: previewOpen ? (mobile ? 'Open chat' : 'Hide preview') : 'Open preview',
                  icon: <Icon name={previewOpen ? 'sidebar-collapse' : 'sidebar-expand'} size={14} />,
                  pressed: previewOpen,
                  onClick: () => showPreview(!previewOpen),
                },
              panel && {
                label: panelOpen ? 'Hide panel' : 'Show panel',
                icon: <Icon name={panelOpen ? 'fold' : 'unfold'} size={14} />,
                pressed: panelOpen,
                onClick: () => setPanelOpen(!panelOpen),
              },
              !loading && {
                label: 'Terminal in this folder',
                text: 'Open terminal',
                icon: <TerminalIcon />,
                onClick: () => openTerminal(),
              },
              !loading && {
                label: 'Diff of the worktrees used here',
                text: 'Open diff',
                icon: <Icon name="diff" size={14} />,
                onClick: () => openTab('diff'),
              },
              !loading && {
                label: session.hidden ? 'Unarchive' : 'Archive',
                icon: <ArchiveIcon unarchive={!!session.hidden} />,
                onClick: () => (session.hidden ? mutate('sessions.unhide', { id }) : archive(id, true)).catch(fail),
              },
              !loading && {
                label: 'Search this chat (⌘F)',
                text: 'Search',
                pressed: searching,
                onClick: () => setSearching(!searching),
              },
              !loading && {
                label: watching ? 'Notifying after every turn' : 'Notify me after every turn',
                text: watching ? 'Stop notifying' : 'Notify me after every turn',
                pressed: watching,
                onClick: () => mutate(watching ? 'sessions.unwatch' : 'sessions.watch', { session: id }).catch(fail),
              },
              { label: 'Copy ID', onClick: () => navigator.clipboard.writeText(id).catch(fail) },
              {
                label: 'Reload transcript',
                onClick: () => mutate('sessions.transcript_reset', { session: id }).catch(fail),
              },
            ]}
          />
        </div>
        {panel && panelOpen && <Panel key={id} session={id} {...panel} />}
        <Preview
          id={id}
          open={previewRows && previewStates ? preview.shown : undefined}
          active={preview.active}
          onSelect={openTab}
          onClose={closePreviewTab}
          onCollapse={() => showPreview(false)}
          tabs={preview.tabs.map(tab => {
            if (tab === 'terminal')
              return {
                key: tab,
                label: 'Terminal',
                icon: <TerminalIcon size={12} />,
                content: <CardSlot component="term/Terminal" props={terminalProps} id={`${slot ?? id}/terminal`} />,
              }
            if (tab === 'diff')
              return {
                key: tab,
                label: 'Diff',
                icon: <Icon name="diff" />,
                content: <Diff key={id} session={id} activity={`${last?.uuid} ${session.status}`} />,
              }
            const path = tab.slice('doc:'.length)
            const unsent = isUnsent(path)
            const image = unsent || IMAGE.test(path)
            const name = unsent ? 'Unsent image' : path.split('/').pop()!
            return {
              key: tab,
              label: name,
              title: unsent ? name : path,
              icon: <Icon name={image ? 'image' : TXT.test(path) ? 'file' : 'markdown'} />,
              content: image ? <ImageView key={tab} path={path} cwd={cwd} /> : <Doc key={tab} path={path} cwd={cwd} />,
            }
          })}
        >
          {searching && (
            <FindBar
              root={scroller}
              deps={[messages]}
              label="Search this chat"
              upward
              onClose={() => setSearching(false)}
            />
          )}
          <div
            style={{
              position: 'relative',
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              ref={scroller}
              onScroll={e => {
                scrolledAt.current = Date.now()
                const { scrollTop, scrollHeight, clientHeight } = e.currentTarget
                setAway(scrollTop < -AWAY_FROM_END)
                if (
                  rows &&
                  rows.length >= limit &&
                  scrollHeight - clientHeight + scrollTop < clientHeight * PREFETCH_SCREENS
                )
                  setLimit(limit + PAGE)
              }}
              style={{
                flex: 1,
                minHeight: 0,
                overflow: 'auto',
                overscrollBehavior: 'contain',
                overflowAnchor: 'none',
                display: 'flex',
                flexDirection: 'column-reverse',
              }}
            >
              <div>
                {error && <div style={{ ...BUBBLE, color: 'var(--bad)' }}>{error}</div>}
                {items}
                <Sending session={session} sends={sending} onError={setError} />
                {opened.current && (
                  <div
                    className="collapse"
                    data-open={typing || undefined}
                    style={
                      typing
                        ? undefined
                        : last?.role === 'assistant' && !isTool(last)
                          ? { transitionDuration: '.4s', transitionTimingFunction: 'ease-out' }
                          : { transition: 'none' }
                    }
                  >
                    <div>
                      <div style={BUBBLE}>
                        <Working since={lastVisible?.at} tokens={spent} />
                      </div>
                    </div>
                  </div>
                )}
                {running}
                {compacting && (
                  <div style={BUBBLE}>
                    <Working since={new Date(compacting.at).toISOString()} icon="fold" label="Compacting" />
                  </div>
                )}
                <QueuedMessage session={session} onError={setError} />
              </div>
            </div>
            {away && (
              <button
                type="button"
                className="icon round fade-in"
                title="Jump to latest"
                aria-label="Jump to latest"
                style={{ position: 'absolute', bottom: 12, left: 12, zIndex: 2, boxShadow: 'var(--shadow)' }}
                onClick={() => requestAnimationFrame(() => scroller.current?.scrollTo({ top: 0, behavior: 'smooth' }))}
              >
                <Icon name="arrow-down" size={14} />
              </button>
            )}
          </div>
          <div className="composer-footer">
            {!session.backend && <LoginWarning />}
            <ChatArchived.Provider value={!!session.hidden}>
              {decision && <DecisionPanel session={session} decision={decision} onError={setError} />}
              <Composer
                session={session}
                replies={messages.filter(m => m.role === 'assistant' && !isTool(m))}
                onStop={stop}
                onError={setError}
              />
            </ChatArchived.Provider>
          </div>
        </Preview>
      </div>
    </Reactions.Provider>
  )
}
