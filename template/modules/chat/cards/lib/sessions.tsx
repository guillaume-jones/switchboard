import {
  Fragment,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { mutate, Region, run, useQuery } from 'switchboard'
import {
  clickedCode,
  copyCode,
  DOC,
  fileChip,
  IMAGE,
  quote,
  renderMarkdown,
  sendOpenDoc,
  sendQuote,
  sourceLines,
} from 'base/lib/markdown'
import { useBlockActions, type BlockAction } from 'base/lib/blocks'
import {
  normalize,
  KINDS,
  markReactions,
  parseReactions,
  pendingOf,
  REACTIONS,
  Reactions,
  reactionsKey,
  takeReactions,
  withReactions,
} from './reactions'
import { unsentPath, useImage } from './image'
import { useMobile } from 'base/lib/theme'
import { Icon } from 'base/lib/icons'
import { DictateButton, speechInserter } from './dictate'
import { setDraft, useDraft } from 'base/lib/drafts'
import { openChat } from './chats'

export { setDraft, useDraft }
export { NEW_CHAT, newChat, openChat, type ChatContext } from './chats'

type Decision = { tool_name: string; tool_input: Record<string, any>; at: number }
type Question = {
  question: string
  header?: string
  options: { label: string; description?: string }[]
  multiSelect?: boolean
}

const MESSAGE: CSSProperties = { margin: '4px 0', maxHeight: 160, overflow: 'auto' }
export const BUBBLE: CSSProperties = {
  padding: '6px 10px',
  borderBottom: '1px solid var(--border)',
  overflowWrap: 'anywhere',
}
const USER: CSSProperties = { background: 'var(--raised)', boxShadow: 'inset 3px 0 var(--accent)' }
const ASSISTANT: CSSProperties = { boxShadow: 'inset 3px 0 var(--claude)' }

/** A saved attachment's path (alone or on an older "Attached file:" line), or an unsent one's placeholder. */
const ATTACHMENT =
  /(?:^Attached file: )?(\/\S*\/data\/attachments\/[\w-]+\/[\w.-]*[\w-])|\u2063\u00a0+([^\u2063\n]+?)\u00a0+\u2063|\[file: ([^\]\n]+)\]/gm
/** A message's text without its attachments, for matching a sent prompt to the message it became. */
const withoutAttachments = (text: string) =>
  text
    .replace(ATTACHMENT, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .trim()
/** The file's name padded with no-break spaces between invisible separators, which `trim` keeps: a chip's exact text. */
const placeholder = (name: string) => `\u2063\u00a0\u00a0${name.replace(/[\u2063\n]/g, '_')}\u00a0\u00a0\u2063`
/** A file's placeholder as `text` holds it: older drafts have `[file: name]`. */
const placeholderIn = (text: string, name: string) => {
  const current = placeholder(name)
  return text.includes(current) ? current : `[file: ${name.replace(/[\]\n]/g, '_')}]`
}
/** The code Zed inlines for an `@file#L1:2` mention, which the message already links to: shown as a fenced code block. */
const CONTEXT = /<context ref="file:\/\/[^"]*?(?:\.(\w+))?(?:#[^"]*)?">\n?([\s\S]*?)\n?<\/context>/g
const escapeHtml = (value: string) => value.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)

/**
 * A transcript message: your messages with an accent bar, Claude's with a Claude-orange bar. `faded` for ones not yet in
 * the transcript. Attachments in your messages show as chips where they appear in the text; saved ones open the file on
 * desktop, and images show on hover (see `ImagePeek`). Your reactions (`<reactions>`) show on the reply blocks they
 * are about, not in your message. Blocks of other messages can be quoted, and those of the reply `uuid` reacted to
 * (`Reactions`), see `useBlockActions`.
 */
export function Bubble({
  role,
  label,
  text,
  faded,
  action,
  onRunCode,
  author,
  uuid,
}: {
  role: string
  author?: string
  label: string
  text: string
  faded?: boolean
  action?: ReactNode
  onRunCode?: (code: string) => void
  uuid?: string
}) {
  const opacity = faded ? 0.5 : undefined
  const mobile = useMobile()
  const reactions = useContext(Reactions)
  const reactable = role === 'assistant' && !author && uuid && reactions
  const reacted = reactable ? reactions.reacted.get(uuid) : undefined
  const { body, html, reactionCount } = useMemo(() => {
    const chips: string[] = []
    const { text: said, reactions } = role === 'user' ? parseReactions(text) : { text, reactions: [] }
    const body =
      role === 'user'
        ? said
            .replace(CONTEXT, '```$1\n$2\n```')
            .replace(ATTACHMENT, (_, path?: string, unsent?: string, older?: string) => {
              const label = escapeHtml(path?.split('/').pop() ?? unsent ?? older!)
              chips.push(
                path && (!mobile || IMAGE.test(path) || DOC.test(path))
                  ? fileChip(path, label)
                  : `<button type="button" class="chip file" disabled>${label}</button>`,
              )
              return `ATTACHMENTCHIP${chips.length - 1}END`
            })
        : text
    return {
      body,
      reactionCount: reactions.length,
      html: renderMarkdown(body).replace(/ATTACHMENTCHIP(\d+)END/g, (_, i) => chips[Number(i)]),
    }
  }, [role, text, mobile])
  const shown = useMemo(() => markReactions(html, body, reacted), [html, body, reacted])
  const textOf = (lines: string) => normalize(sourceLines(body, lines))
  const react = (lines: string, kind = reacted?.get(textOf(lines))?.kind ?? 'agree') => {
    if (reactable && reacted?.get(textOf(lines))?.state !== 'sent') reactions.toggle(textOf(lines), kind)
  }
  const box = useRef<HTMLDivElement>(null)
  const blocks = useBlockActions((lines): BlockAction[] => {
    const reaction = reacted?.get(textOf(lines))
    return [
      ...(reactable && reaction?.state !== 'sent'
        ? KINDS.map(kind => {
            const { icon, filled, label, tone } = REACTIONS[kind]
            const active = reaction?.kind === kind
            return {
              icon: active ? filled : icon,
              label: active ? 'Take back' : label,
              active,
              tone,
              run: () => react(lines, kind),
            }
          })
        : []),
      {
        icon: 'reply',
        label: 'Reply',
        run: () => box.current && sendQuote(box.current, quote(sourceLines(body, lines))),
      },
      { icon: 'copy', label: 'Copy', menu: true, run: () => navigator.clipboard.writeText(sourceLines(body, lines)) },
    ]
  }, react)
  return (
    <div ref={box} style={{ ...BUBBLE, ...(role === 'user' && !author ? USER : ASSISTANT) }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)', opacity }}>
          <span
            style={{
              color:
                role === 'user' && !author ? 'color-mix(in srgb, var(--accent) 60%, var(--muted))' : 'var(--claude)',
            }}
          >
            {author ?? (role === 'user' ? 'User' : 'Agent')}
          </span>{' '}
          · {label}
        </span>
        {(action || role !== 'user') && (
          <span style={{ marginLeft: 'auto', height: 0, display: 'flex', alignItems: 'center' }}>
            {action}
            {role !== 'user' && <CopyButton text={text} />}
          </span>
        )}
      </div>
      {reactionCount > 0 && !body.trim() ? (
        <div className="message reactions-note" style={{ opacity }}>
          Reacted to messages.
        </div>
      ) : (
        <div
          className="message"
          style={{ opacity }}
          data-runnable={onRunCode ? '' : undefined}
          {...(role !== 'user' ? blocks.handlers : {})}
          onClick={e => {
            copyCode(e, body)
            const code = clickedCode(e.target, '.run-code')
            if (code !== undefined) onRunCode?.(code)
            const lines = (e.target as Element).closest('button.reaction-mark')?.closest<HTMLElement>('[data-block]')
              ?.dataset.block
            if (lines) react(lines)
          }}
          dangerouslySetInnerHTML={{ __html: shown }}
        />
      )}
      {blocks.overlay}
    </div>
  )
}
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="ghost icon small"
      title="Copy this message"
      aria-label="Copy message"
      onClick={() =>
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }
    >
      <Icon name={copied ? 'check' : 'copy'} />
    </button>
  )
}

/**
 * Shows the image of a saved (`data-local`) or unsent (`data-staged`) `[data-image]` chip anywhere on the page next to
 * it, while hovered on desktop or once tapped on phones (until the next tap), until it opens in a preview. Mounted
 * once by `Root`.
 */
export function ImagePeek() {
  const mobile = useMobile()
  const [chip, setChip] = useState<HTMLElement>()
  useEffect(() => {
    const chipOf = (e: Event) =>
      e.composedPath().find((el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute('data-image'))
    const hover = (e: MouseEvent) => setChip(chipOf(e))
    const tap = (e: MouseEvent) => {
      const next = chipOf(e)
      setChip(current => (next === current ? undefined : next))
    }
    const opened = () => setChip(undefined)
    document.addEventListener(mobile ? 'click' : 'mouseover', mobile ? tap : hover, { capture: true, passive: true })
    document.addEventListener('open-doc', opened)
    return () => {
      document.removeEventListener(mobile ? 'click' : 'mouseover', mobile ? tap : hover, true)
      document.removeEventListener('open-doc', opened)
    }
  }, [mobile])
  useEffect(() => {
    if (!chip) return
    const close = () => setChip(undefined)
    const escape = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && close()
    document.addEventListener('scroll', close, { capture: true, passive: true, once: true })
    window.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', escape)
    }
  }, [chip])
  return chip?.isConnected ? <Peek key={chip.dataset.staged ?? chip.dataset.local} chip={chip} /> : null
}

function Peek({ chip }: { chip: HTMLElement }) {
  const { local, staged } = chip.dataset
  const { src, name, error } = useImage(staged ? unsentPath(staged) : local!)
  const rect = chip.getBoundingClientRect()
  const below = rect.top < window.innerHeight / 2
  const style = {
    ...(below ? { top: rect.bottom + 6 } : { bottom: window.innerHeight - rect.top + 6 }),
    ...(rect.left < window.innerWidth / 2
      ? { left: Math.max(8, rect.left) }
      : { right: Math.max(8, window.innerWidth - rect.right) }),
    ['--room' as string]: `${(below ? window.innerHeight - rect.bottom : rect.top) - 16}px`,
  } as CSSProperties
  return (
    <div className="image-peek" style={style}>
      {src ? (
        <img src={src} alt={name} />
      ) : error ? (
        <div className="empty">{error}</div>
      ) : (
        <div className="empty">
          <Spinner />
        </div>
      )}
    </div>
  )
}
export const WAITING = ['needs_permission', 'needs_input']
export const TONES: Record<string, string> = {
  working: 'info',
  waiting: 'agents',
  needs_permission: 'needs',
  needs_input: 'needs',
  question: 'warn',
  ready: 'good',
  errored: 'bad',
  failure: 'bad',
}
const HOSTS: Record<string, string> = {
  background: 'Claude',
  switchboard: 'Switchboard',
  'dev.zed.Zed': 'Zed',
  'com.mitchellh.ghostty': 'Ghostty',
  'com.apple.Terminal': 'Terminal',
  'com.googlecode.iterm2': 'iTerm',
  ghostty: 'Ghostty',
  zed: 'Zed',
  vscode: 'VS Code',
  WezTerm: 'WezTerm',
}
export const MODELS = ['fable', 'opus', 'sonnet', 'haiku']

/** A command other than `claude` that runs chats: a line `<name> <label> <command> [<model it can't run>...]` of config `sessions.backends`. */
export type Backend = { name: string; label: string; command: string; excluded: string[] }

export function useBackends(): Backend[] {
  const value = useQuery<{ value: string | null }>('config_entries', { key: 'sessions.backends' })?.[0]?.value ?? ''
  return useMemo(
    () =>
      value
        .split('\n')
        .map(line => line.trim().split(/\s+/))
        .filter(words => words.length > 2)
        .map(([name, label, command, ...excluded]) => ({ name, label, command, excluded })),
    [value],
  )
}

/**
 * Picks one of `MODELS` by name, except those `excluded`; `onChange` gets the model's name, `value` is a name too (none
 * shows "Model"). A text field focused before it opened gets focus back once a model is picked.
 */
export function ModelSelect({
  value,
  onChange,
  className,
  disabled,
  excluded = [],
}: {
  value?: string
  onChange: (name: string) => void
  className?: string
  disabled?: boolean
  excluded?: string[]
}) {
  const typing = useRef<HTMLElement | null>(null)
  return (
    <select
      className={className}
      aria-label="Model"
      title="Change model"
      disabled={disabled}
      value={value ?? ''}
      onPointerDown={() => {
        const focused = document.activeElement
        typing.current = focused instanceof HTMLTextAreaElement || focused instanceof HTMLInputElement ? focused : null
      }}
      onChange={e => {
        onChange(e.target.value)
        typing.current?.focus()
      }}
    >
      {!value && <option value="">Model</option>}
      {MODELS.filter(name => !excluded.includes(name)).map(name => (
        <option key={name} value={name}>
          {name[0].toUpperCase() + name.slice(1)}
        </option>
      ))}
    </select>
  )
}

export const hostName = (session: Session) => HOSTS[session.host ?? ''] ?? session.host ?? 'Unknown app'

export type Session = {
  id: string
  title: string
  provisional?: number
  status: string
  cwd: string | null
  host: string | null
  kind: string | null
  short_id: string | null
  live: number
  last_message: string | null
  last_prompt: string | null
  decision: string | null
  updated: string
  hidden: number
  unread?: number
  model?: string | null
  effort?: string | null
  permission_mode?: string | null
  backend?: string | null
}

/** Archives a session, first moving `client` off it to the next chat in the sidebar, else the previous, else a new chat. */
export function useArchive(client: string) {
  const sessions = useQuery<Session>('sessions.recent', { limit: 50, hidden: 0, agent: 0 }) ?? []
  return (id: string, open: boolean) => {
    const at = sessions.findIndex(s => s.id === id)
    const next = sessions[at + 1] ?? sessions[at - 1]
    const away = open ? openChat(client, next?.id ?? '') : Promise.resolve(0)
    return away.then(() => mutate('sessions.hide', { id }))
  }
}

/** `path`'s existence and subfolders, checked by `sessions.check-folder` once typing pauses. */
function useFolderCheck(path: string) {
  const folder = path.trim()
  useEffect(() => {
    if (!folder) return
    const timer = setTimeout(() => run('sessions.check-folder', { path: folder }).catch(console.error), 300)
    return () => clearTimeout(timer)
  }, [folder])
  return useQuery<{ found: number; children: string | null }>('sessions_folder_checks', { path: folder })?.[0]
}

export function useFolderMissing(path: string) {
  const check = useFolderCheck(path)
  return !!path.trim() && check?.found === 0
}

export const tilde = (path: string) => path.replace(/^\/(Users|home)\/[^/]+/, '~')
export const short = (path: string) => tilde(path).replace(/^~\/Documents\//, '')

/**
 * A folder field (a bare name is under ~/Documents): on focus, lists recently used folders matching what is typed since,
 * then the subfolders of the typed folder. Tab completes into the highlighted folder.
 */
export function FolderPicker({
  value,
  onChange,
  onPick = onChange,
  below,
  wrapper = 'folder-picker',
  onKeyDown,
  onBlur,
  ...input
}: {
  value: string
  onChange: (cwd: string) => void
  onPick?: (cwd: string) => void
  below?: boolean
  wrapper?: string
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [filter, setFilter] = useState<string>()
  const folders = useQuery<{ cwd: string }>('sessions.folders', { limit: filter === undefined ? 0 : 50 }) ?? []
  const [active, setActive] = useState(0)
  const needle = filter ?? ''
  const dir = needle.slice(0, needle.lastIndexOf('/') + 1)
  const base = needle.slice(dir.length).toLowerCase()
  const children: string[] = JSON.parse(
    useFolderCheck(filter === undefined ? '' : dir || '~/Documents/')?.children ?? '[]',
  )
  const recent = folders
    .map(f => (/^[~/]/.test(needle) ? tilde(f.cwd) : short(f.cwd)))
    .filter(f => f.toLowerCase().includes(needle.trim().toLowerCase()))
  const full = (path: string) => (/^[~/]/.test(path) ? path : `~/Documents/${path}`)
  const used = new Set(recent.map(full))
  const nested = children
    .filter(name => name.toLowerCase().startsWith(base) && (base.startsWith('.') || !name.startsWith('.')))
    .map(name => dir + name)
    .filter(path => !used.has(full(path)))
  const matches = [...recent, ...nested]
  const open = filter !== undefined && matches.length > 0
  const missing = useFolderMissing(value)
  const mobile = useMobile()
  const highlighted = matches[Math.min(active, matches.length - 1)]
  const pick = (cwd: string) => {
    onPick(cwd)
    setFilter(undefined)
  }
  const type = (text: string) => {
    onChange(text)
    setFilter(text)
    setActive(0)
  }

  return (
    <div className={wrapper} style={{ position: 'relative' }}>
      <input
        {...input}
        value={value}
        onFocus={e => {
          if (!mobile) e.currentTarget.select()
          setFilter('')
          setActive(0)
        }}
        onBlur={e => {
          setFilter(undefined)
          onBlur?.(e)
        }}
        onChange={e => type(e.target.value)}
        onKeyDown={e => {
          if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            setActive(i => (i + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
          } else if (open && e.key === 'Tab' && !e.shiftKey) {
            e.preventDefault()
            type(`${highlighted}/`)
          } else if (open && e.key === 'Enter') {
            e.preventDefault()
            pick(highlighted)
          } else if (open && e.key === 'Escape') {
            e.stopPropagation()
            setFilter(undefined)
          } else onKeyDown?.(e)
        }}
        aria-invalid={missing}
        title={missing ? 'No such folder' : input.title}
        role="combobox"
        aria-expanded={open}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
      />
      {open && (
        <div className={below ? 'folder-list below' : 'folder-list'} role="listbox">
          {matches.map((cwd, i) => (
            <button
              key={cwd}
              role="option"
              aria-selected={i === active}
              title={cwd}
              onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(cwd)}
            >
              {cwd}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export type Attachment = { id: string; name: string }
const parseFiles = (value: string): Attachment[] => (value ? JSON.parse(value) : [])

/** A follow-up waiting in `sessions.queue` (`queued`, or `failed` with its error) or being sent by `sessions.flush`. */
export type Outbox = {
  session: string
  state: 'queued' | 'failed' | 'sending'
  text: string
  files: string
  queued_at: number
  error: string | null
  sent_at: number | null
}
const NO_OUTBOX: Outbox[] = []
export const useOutbox = (session: string) => useQuery<Outbox>('sessions_outbox', { session }) ?? NO_OUTBOX

/**
 * Messages being sent, from this client at once and from `sessions_outbox`, kept until the transcript shows them (see
 * `SessionTranscript`), so a message never blinks out between leaving the outbox and reaching the transcript.
 */
export type Pending = { text: string; at: number }
const pending = new Map<string, Pending[]>()
const NONE: Pending[] = []
const pendingListeners = new Set<() => void>()
const subscribeToPending = (listener: () => void) => {
  pendingListeners.add(listener)
  return () => void pendingListeners.delete(listener)
}
export const setPending = (session: string, update: (sends: Pending[]) => Pending[]) => {
  const next = update(pending.get(session) ?? NONE)
  if (next === pending.get(session)) return
  pending.set(session, next)
  pendingListeners.forEach(listener => listener())
}
/**
 * Whether `text` holds `message` as whole lines, alone or among follow-ups joined by a blank line (`sessions.queue_add`) or
 * a line break (Claude Code). An attachment-only message matches any text with an attachment.
 */
export const containsMessage = (text: string, message: string) => {
  const body = withoutAttachments(text)
  const sent = withoutAttachments(message)
  return sent ? `\n${body}\n`.includes(`\n${sent}\n`) : text.replace(ATTACHMENT, '') !== text
}
export const usePending = (session: string) =>
  useSyncExternalStore(subscribeToPending, () => pending.get(session) ?? NONE)
/** An outbox message's text with its `{{attachment:<id>}}` references shown as the message box's placeholders. */
export const outboxText = ({ text, files }: Outbox) =>
  parseFiles(files).reduce((shown, f) => shown.replaceAll(`{{attachment:${f.id}}}`, placeholder(f.name)), text)

/** Images are re-encoded to at most this many pixels per side, about what Claude reads them at, to keep uploads small. */
const MAX_SIDE = 2000
const READABLE = ['image/png', 'image/jpeg', 'image/webp']
const base64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve((reader.result as string).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

async function shrink(file: File): Promise<{ name: string; blob: Blob }> {
  const bitmap =
    file.type.startsWith('image/') && file.type !== 'image/gif' ? await createImageBitmap(file).catch(() => null) : null
  if (!bitmap) return { name: file.name, blob: file }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  if (scale === 1 && READABLE.includes(file.type)) {
    bitmap.close()
    return { name: file.name, blob: file }
  }
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale))
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
  const blob = await canvas.convertToBlob({ type, quality: 0.9 })
  return { name: `${file.name.replace(/\.[^.]*$/, '') || 'image'}.${type.split('/')[1]}`, blob }
}

/** Uploads a file to `sessions.attach`; a command given its id saves it under data/attachments. */
async function upload(file: File): Promise<Attachment> {
  const { name, blob } = await shrink(file)
  const id = crypto.randomUUID()
  await mutate('sessions.attach', { id, name: name || 'file', data: await base64(blob) })
  return { id, name }
}

export const draftKey = (session: string) => `Composer.draft.${session}`
const filesKey = (session: string) => `Composer.files.${session}`

/** Puts a queued or failed follow-up back into its message box, ahead of anything typed since. */
function unqueue(entry: Outbox) {
  const { session } = entry
  setDraft(draftKey(session), current =>
    [takeReactions(session, outboxText(entry)), current].filter(Boolean).join('\n\n'),
  )
  setDraft(filesKey(session), current => {
    const files = [...parseFiles(entry.files), ...parseFiles(current)]
    return files.length ? JSON.stringify(files) : ''
  })
  setPending(session, sends => sends.filter(p => !containsMessage(outboxText(entry), p.text)))
  return mutate('sessions.queue_cancel', { session, queued_at: entry.queued_at })
}

/** Takes quotes (`sendQuote`) from inside `root` into session `id`'s draft, focusing the `box` text area under `root`. */
export function useQuotes(root: RefObject<HTMLElement | null>, id: string, box: string) {
  const mobile = useMobile()
  useEffect(() => {
    const element = root.current
    if (!element) return
    const onQuote = (e: Event) => {
      e.preventDefault()
      e.stopPropagation()
      setDraft(
        draftKey(id),
        current => `${current.trimEnd() ? `${current.trimEnd()}\n\n` : ''}${(e as CustomEvent<string>).detail}\n\n`,
      )
      if (mobile) return
      requestAnimationFrame(() => {
        const area = element.querySelector<HTMLTextAreaElement>(box)
        area?.focus()
        area?.setSelectionRange(area.value.length, area.value.length)
      })
    }
    element.addEventListener('quote', onQuote)
    return () => element.removeEventListener('quote', onQuote)
  }, [id, mobile])
}

const CLOCK_SKEW = 5000
export const isCompact = ({ text }: Pending) => /^\/compact\b/.test(text.trim())

/**
 * Messages sent to `session` from this device (`usePending`) or still being sent from another (`useOutbox`), until they
 * show up in its `messages`, each with its outbox entry once Claude has been sent it. Shown with `Sending`.
 */
export function useSending(
  session: string,
  messages: { role: string; at: string; text: string; tool_id?: string | null }[],
) {
  const entries = useOutbox(session)
  const pending = usePending(session)
  const echoed = ({ text, at }: Pending) =>
    messages.some(
      m =>
        (m.role === 'user' || m.role === 'command') &&
        !m.tool_id &&
        Date.parse(m.at) >= at - CLOCK_SKEW &&
        containsMessage(m.text, text),
    )
  const outboxed = (state: (s: Outbox['state']) => boolean, { text, at }: Pending) =>
    entries.find(e => state(e.state) && e.queued_at >= at - CLOCK_SKEW && containsMessage(outboxText(e), text))
  useEffect(() => {
    setPending(session, sends => {
      const kept = sends.filter(p => !echoed(p))
      const added = entries
        .filter(e => e.state === 'sending' && !kept.some(p => containsMessage(outboxText(e), p.text)))
        .map(e => ({ text: outboxText(e), at: e.queued_at }))
        .filter(p => !echoed(p))
      return kept.length === sends.length && !added.length ? sends : [...kept, ...added]
    })
  }, [messages, entries, pending])
  return pending
    .filter(p => !echoed(p) && !outboxed(s => s !== 'sending', p))
    .map(p => ({ ...p, entry: outboxed(s => s === 'sending', p) }))
}

/** `useSending`'s messages as faded user messages, with an interrupt for one Claude has been sent but not taken. */
export function Sending({
  session,
  sends,
  onError,
}: {
  session: Session
  sends: ReturnType<typeof useSending>
  onError: (message: string) => void
}) {
  return sends
    .filter(p => !isCompact(p))
    .map(p => (
      <Bubble
        key={`${p.at}:${p.text}`}
        role="user"
        label="Sending"
        text={p.text}
        faded
        action={
          p.entry &&
          interruptible(session, p.entry) && (
            <button
              type="button"
              className="ghost"
              style={QUEUE_BUTTON}
              title="Stop Claude's turn, but not its subagents, so it reads this now (⌘↩ with an empty message box)"
              onClick={() =>
                run('sessions.stop', { session: session.id, deliver: '1' }).catch((e: Error) => onError(e.message))
              }
            >
              Interrupt
            </button>
          )
        }
      />
    ))
}

export const busy = (session: Session) => ['working', 'waiting'].includes(session.status)

/** A message Claude has been sent but not taken yet, which `sessions.stop` with deliver hands to it at once. */
export const interruptible = (session: Session, entry: Outbox) =>
  session.kind === 'background' && entry.state === 'sending' && !!entry.sent_at

/**
 * The `text`-style param and `attachments` for a command taking files: each file's placeholder becomes
 * `{{attachment:<id>}}`, which the command replaces with its saved path. Files whose placeholder was deleted are dropped.
 */
export function withAttachments<K extends string>(param: K, prompt: string, files: Attachment[]) {
  let text = prompt
  const used: Attachment[] = []
  for (const f of files) {
    const mark = placeholderIn(text, f.name)
    if (!text.includes(mark)) void mutate('sessions.detach', { id: f.id })
    else {
      text = text.replace(mark, `{{attachment:${f.id}}}`)
      used.push(f)
    }
  }
  return { [param]: text, ...(used.length ? { attachments: used.map(f => f.id).join(',') } : {}) } as Record<
    K,
    string
  > & {
    attachments?: string
  }
}

type SendMode = 'send' | 'fork' | 'queue'

export type Reply = { uuid: string; text: string }

const MIN_QUOTE = 20
const plain = (text: string) =>
  text
    .replace(/[*_`#>|~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

/** The latest of `replies` that contains a line of `text` at least MIN_QUOTE long, else the latest reply. */
export const forkPoint = (text: string, replies: Reply[]) => {
  const lines = text
    .split('\n')
    .map(plain)
    .filter(line => line.length >= MIN_QUOTE)
  return (replies.findLast(reply => lines.some(line => plain(reply.text).includes(line))) ?? replies.at(-1))?.uuid
}

export const QUEUE_BUTTON: CSSProperties = { minHeight: 0, padding: '0 8px', fontSize: 12 }

/**
 * The follow-up queued for a session, shown as a faded user message, or with its error if sending it failed. Cancel (Esc
 * in the message box) moves it back into the message box; Send now (⌘↩ with an empty message box) sends it while Claude
 * works, folded into its turn, and
 * Retry sends a failed one again.
 */
export function QueuedMessage({ session, onError }: { session: Session; onError: (message: string) => void }) {
  const entry = useOutbox(session.id).find(e => e.state !== 'sending')
  if (!entry) return null
  const fail = (e: Error) => onError(e.message)
  const failed = entry.state === 'failed'
  return (
    <Bubble
      role="user"
      label={failed ? `Not sent · ${entry.error}` : 'Queued'}
      text={outboxText(entry)}
      faded
      action={
        <span style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className="ghost"
            style={QUEUE_BUTTON}
            title="Back to the message box (Esc)"
            onClick={() => unqueue(entry).catch(fail)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="ghost"
            style={QUEUE_BUTTON}
            title={failed ? 'Send again' : 'Send now (⌘↩ with an empty message box)'}
            onClick={() =>
              mutate('sessions.queue_send', { session: session.id, interject: failed ? 0 : 1 }).catch(fail)
            }
          >
            {failed ? 'Retry' : 'Send now'}
          </button>
        </span>
      }
    />
  )
}

type Command = { cwd: string; name: string; skill: number }

const REPEAT_WITHIN = 1000

/**
 * A rounded message box over drafts kept under `draft` and `files` (see `useDraft`). Files are attached by pasting,
 * dropping or picking them, and are placeholders in the text where they were added, drawn as chips by a layer over the
 * textarea and edited as one character. Send (or the `send` action of its `composer` region, ⌘↩) calls `onSend`, which clears the drafts when it takes the message;
 * `button` replaces the send icon and `actions` sit before it.
 */
export function MessageBox({
  draft,
  files: filesKey,
  placeholder: hint,
  onSend,
  onError,
  onKeyDown,
  button,
  actions,
  cwd,
  onStop,
  modes,
  sendEmpty,
}: {
  draft: string
  files: string
  placeholder: string
  onSend: (prompt: string, files: Attachment[], mode: SendMode) => void
  onError: (message: string) => void
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void
  button?: ReactNode
  actions?: ReactNode
  cwd?: string | null
  /** Replaces send with a stop button while the box is empty. */
  onStop?: () => void
  /** Other sends: a long press on send shows them, and the composer region has an action for each. */
  modes?: Exclude<SendMode, 'send'>[]
  /** Whether sending without text sends something. */
  sendEmpty?: boolean
}) {
  const [text, setText] = useDraft(draft)
  const ownCommands = useQuery<Command>('sessions_commands', { cwd: cwd ?? '' })
  // Every folder's commands are thousands of rows, so they load only for a folder without its own.
  const allCommands = useQuery<Command>('sessions_commands', ownCommands?.length === 0 ? {} : { cwd: '' })
  const scopedRows = ownCommands?.length ? ownCommands : allCommands
  const commands = useMemo(
    () => [...new Set(scopedRows?.map(c => c.name))].filter(name => !name.startsWith('_')),
    [scopedRows],
  )
  const [caret, setCaret] = useState(text.length)
  const token = /(?:^|\s)\/(\S*)$/.exec(text.slice(0, caret))
  const typed = token?.[1].toLowerCase()
  const [dismissed, setDismissed] = useState<string>()
  const [active, setActive] = useState(0)
  const matches =
    typed === undefined || dismissed === text
      ? []
      : commands
          .filter(name => name.includes(typed))
          .sort((a, b) => Number(!a.startsWith(typed)) - Number(!b.startsWith(typed)))
  const highlighted = Math.min(active, matches.length - 1)
  const pickCommand = (name: string) => {
    const start = caret - typed!.length - 1
    const end = caret + /^\S*/.exec(text.slice(caret))![0].length
    const inserted = `/${name} `
    const at = start + inserted.length
    setText(text.slice(0, start) + inserted + text.slice(end).replace(/^ /, ''))
    setCaret(at)
    requestAnimationFrame(() => {
      box.current?.focus()
      box.current?.setSelectionRange(at, at)
    })
  }
  const [filesDraft, setFilesDraft] = useDraft(filesKey)
  const [uploading, setUploading] = useState<string[]>([])
  const [dictating, setDictating] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const mobile = useMobile()
  const selection = useRef([0, 0])
  const chips = useMemo(() => {
    const found: { start: number; end: number; name: string; id?: string }[] = []
    for (const file of [...parseFiles(filesDraft), ...uploading.map(name => ({ name, id: undefined }))]) {
      const mark = placeholderIn(text, file.name)
      let start = text.indexOf(mark)
      while (found.some(c => c.start === start)) start = text.indexOf(mark, start + 1)
      if (start >= 0) found.push({ ...file, start, end: start + mark.length })
    }
    return found.sort((a, b) => a.start - b.start)
  }, [text, filesDraft, uploading])
  useLayoutEffect(() => {
    if (!layer.current || !box.current) return
    layer.current.style.padding = getComputedStyle(box.current).padding
    layer.current.scrollTop = box.current.scrollTop
  }, [chips, mobile])
  useEffect(() => {
    if (!mobile) box.current?.focus()
  }, [draft])
  const attach = (list: FileList | null) => {
    const names = new Set([...parseFiles(filesDraft).map(f => f.name), ...uploading])
    const files = [...(list ?? [])].map(file => {
      const [, stem, extension] = /^(.*?)(\.[^.]*)?$/.exec(file.name || 'file')!
      let name = file.name || 'file'
      for (let n = 2; names.has(name) || text.includes(placeholder(name)); n++) name = `${stem}-${n}${extension ?? ''}`
      names.add(name)
      return new File([file], name, { type: file.type })
    })
    if (!files.length) return
    const at = box.current?.selectionStart ?? text.length
    setText(text.slice(0, at) + files.map(file => placeholder(file.name)).join(' ') + text.slice(at))
    setUploading(current => [...current, ...files.map(file => file.name)])
    for (const file of files)
      upload(file)
        .then(({ id }) => setFilesDraft(current => JSON.stringify([...parseFiles(current), { id, name: file.name }])))
        .catch((e: Error) => onError(e.message))
        .finally(() => setUploading(current => current.filter(name => name !== file.name)))
  }
  const insertSpeech = speechInserter(box, setText, mobile)
  const empty = !text.trim() && !sendEmpty
  const stoppable = !!onStop && empty && !dictating
  const settledAt = useRef(Infinity)
  useLayoutEffect(() => {
    settledAt.current = Infinity
    const frame = requestAnimationFrame(() => (settledAt.current = performance.now()))
    return () => cancelAnimationFrame(frame)
  }, [empty, stoppable])
  // A second press of send, which a lagging app handles only once the box is empty. Its timeStamp is when it was pressed.
  const isRepeat = (event?: { timeStamp: number }) =>
    (event?.timeStamp ?? performance.now()) < settledAt.current + REPEAT_WITHIN
  const send = (mode: SendMode = 'send', event?: { timeStamp: number }) => {
    collapse()
    if (uploading.length || dictating || (empty && isRepeat(event))) return
    for (const [, used] of text.matchAll(/(?:^|\s)\/(\S+)/g))
      if (commands.includes(used)) mutate('sessions.command_used', { name: used }).catch(console.error)
    const message = text.trim()
    const leading = /^\/(\S+)/.exec(message)?.[1]
    const isSkill = scopedRows?.some(c => c.skill && c.name === leading)
    onSend(isSkill ? ` ${message}` : message, parseFiles(filesDraft), mode)
    if (mobile) box.current?.blur()
  }
  const [expanded, setExpanded] = useState<false | 'open' | 'closing'>(false)
  const collapse = () => setExpanded(current => current && 'closing')
  const press = useRef<{ timer?: number; long?: boolean }>({})
  const sendModes = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (expanded !== 'open') return
    const outside = (e: PointerEvent) => sendModes.current?.contains(e.target as Node) || collapse()
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [expanded])
  const releasePress = () => clearTimeout(press.current.timer)
  return (
    <Region
      name="composer"
      actions={Object.fromEntries(
        (['send', ...(modes ?? [])] as const).map(mode => [mode, (_: unknown, event?: Event) => send(mode, event)]),
      )}
    >
      <div style={{ flex: 1, minWidth: 0, position: 'relative' }}>
        {matches.length > 0 && (
          <div className="folder-list" role="listbox">
            {matches.map((name, i) => (
              <button
                key={name}
                type="button"
                role="option"
                aria-selected={i === highlighted}
                onMouseDown={e => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pickCommand(name)}
              >
                /{name}
              </button>
            ))}
          </div>
        )}
        <form
          className="composer dictation-field"
          data-filled={text ? '' : undefined}
          onSubmit={e => {
            e.preventDefault()
            send()
          }}
          onPaste={e => {
            if (!e.clipboardData.files.length) return
            e.preventDefault()
            attach(e.clipboardData.files)
          }}
          onDragOver={e => e.preventDefault()}
          onDrop={e => {
            e.preventDefault()
            attach(e.dataTransfer.files)
          }}
        >
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={e => {
              attach(e.target.files)
              e.target.value = ''
            }}
          />
          <div className="composer-field" data-chips={chips.length ? '' : undefined}>
            <textarea
              ref={box}
              value={text}
              onChange={e => {
                setText(e.target.value)
                setCaret(e.target.selectionStart)
                selection.current = [e.target.selectionStart, e.target.selectionEnd]
                setActive(0)
              }}
              onSelect={e => {
                const { selectionStart, selectionEnd, selectionDirection } = e.currentTarget
                const [start, end] = [selectionStart, selectionEnd].map((at, side) => {
                  const chip = chips.find(c => c.start < at && at < c.end)
                  if (!chip) return at
                  const before = selection.current[side]
                  if (before === chip.start) return chip.end
                  if (before === chip.end) return chip.start
                  if (selectionStart !== selectionEnd) return side ? chip.end : chip.start
                  return at - chip.start < chip.end - at ? chip.start : chip.end
                })
                selection.current = [start, end]
                if (start !== selectionStart || end !== selectionEnd)
                  e.currentTarget.setSelectionRange(start, end, selectionDirection)
                setCaret(start)
              }}
              onScroll={e => layer.current && (layer.current.scrollTop = e.currentTarget.scrollTop)}
              onKeyDown={e => {
                const { selectionStart: at, selectionEnd, selectionDirection } = e.currentTarget
                if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.ctrlKey) {
                  const left = e.key === 'ArrowLeft'
                  const collapsed = at === selectionEnd
                  const backward = selectionDirection === 'backward' || (selectionDirection === 'none' && left)
                  const from = collapsed || backward ? at : selectionEnd
                  const chip = chips.find(c => (left ? c.end : c.start) === from)
                  if (chip && (e.shiftKey || collapsed)) {
                    e.preventDefault()
                    const to = left ? chip.start : chip.end
                    const anchor = !e.shiftKey ? to : collapsed ? at : backward ? selectionEnd : at
                    const [start, end] = [Math.min(anchor, to), Math.max(anchor, to)]
                    selection.current = [start, end]
                    e.currentTarget.setSelectionRange(start, end, to < anchor ? 'backward' : 'forward')
                    return
                  }
                }
                if (at === selectionEnd && !e.metaKey && (e.key === 'Backspace' || e.key === 'Delete')) {
                  const chip = chips.find(c => (e.key === 'Backspace' ? c.end : c.start) === at)
                  // Not prevented: the browser deletes the selected chip itself, which keeps ⌘Z working
                  if (chip) e.currentTarget.setSelectionRange(chip.start, chip.end)
                }
                if (matches.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                  e.preventDefault()
                  setActive((highlighted + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
                } else if (matches.length && (e.key === 'Tab' || (e.key === 'Enter' && !e.metaKey))) {
                  e.preventDefault()
                  pickCommand(matches[highlighted])
                } else if (matches.length && e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setDismissed(text)
                } else if (!(dictating && e.key === 'Escape')) onKeyDown?.(e)
              }}
              placeholder={hint}
              autoComplete="off"
              enterKeyHint="enter"
              rows={1}
            />
            {chips.length > 0 && (
              <div ref={layer} className="composer-layer" aria-hidden="true">
                {chips.map(({ start, end, name, id }, i) => (
                  <Fragment key={id ?? name}>
                    {text.slice(chips[i - 1]?.end ?? 0, start)}
                    <span
                      className="composer-chip"
                      data-staged={id}
                      data-image={id && IMAGE.test(name) ? '' : undefined}
                      onMouseDown={e => {
                        e.preventDefault()
                        box.current?.focus()
                        box.current?.setSelectionRange(end, end)
                      }}
                      onClick={e => {
                        if (id && IMAGE.test(name)) sendOpenDoc(e.currentTarget, unsentPath(id))
                      }}
                    >
                      {text.slice(start, end)}
                    </span>
                  </Fragment>
                ))}
                {text.slice(chips[chips.length - 1].end)}
                {'\u200b'}
              </div>
            )}
          </div>
          {/* On phones, blurring the box folds this row, which would move a button out from under the tap. */}
          <span className="composer-buttons" onMouseDown={e => mobile && e.preventDefault()}>
            {actions}
            <button
              type="button"
              className="ghost icon round attach"
              title="Attach files"
              aria-label="Attach files"
              onClick={() => picker.current?.click()}
            >
              <PaperclipIcon />
            </button>
            <DictateButton key={draft} insert={insertSpeech} onActive={setDictating} onError={onError} />
            {stoppable ? (
              <button
                type="button"
                className="primary icon round send stop"
                title="Stop"
                aria-label="Stop"
                onClick={e => isRepeat(e) || onStop()}
              >
                <StopIcon />
              </button>
            ) : expanded ? (
              <span
                ref={sendModes}
                className="send-modes"
                data-closing={expanded === 'closing' ? '' : undefined}
                onAnimationEnd={() => expanded === 'closing' && setExpanded(false)}
              >
                {(
                  [
                    ['queue', 'Queue until Claude finishes its turn (⌘⇧↩)', <QueueIcon />],
                    [
                      'fork',
                      'Fork from the quoted reply, else the last one, to send (⌘⌥↩)',
                      <Icon name="repo-forked" size={16} />,
                    ],
                    ['send', 'Send (⌘↩)', <SendIcon />],
                  ] as const
                )
                  .filter(([mode]) => mode === 'send' || modes?.includes(mode))
                  .map(([mode, title, icon]) => (
                    <button
                      key={mode}
                      type="button"
                      className="primary icon round send"
                      title={title}
                      aria-label={title}
                      onClick={() => send(mode)}
                    >
                      {icon}
                    </button>
                  ))}
              </span>
            ) : (
              <button
                type="submit"
                className="primary icon round send"
                disabled={empty || uploading.length > 0 || dictating}
                title={modes?.length ? `Send (hold to ${modes.join(' or ')})` : 'Send'}
                aria-label="Send"
                onPointerDown={() => {
                  if (!modes?.length) return
                  press.current = {
                    timer: window.setTimeout(() => ((press.current.long = true), setExpanded('open')), 450),
                  }
                }}
                onPointerUp={releasePress}
                onPointerLeave={releasePress}
                onContextMenu={e => modes?.length && e.preventDefault()}
                onClick={e => {
                  if (!press.current.long) return
                  e.preventDefault()
                  press.current = {}
                }}
              >
                {button ?? <SendIcon />}
              </button>
            )}
          </span>
        </form>
      </div>
    </Region>
  )
}

/**
 * Message box for a session. Send (⌘↩) adds a follow-up to `sessions.queue`, which the desktop sends at once, where Claude
 * takes it at its next pause; queue (⌘⇧↩) holds it until Claude is neither working nor asking for a permission, and fork
 * (⌘⌥↩) sends it to a new session forked at the latest of `replies` it quotes (`forkPoint`), which the card shows as a
 * thread there; without `replies` there is no fork. The card must show the queue with `QueuedMessage`. Sending an empty box sends the queue now, or interrupts Claude's turn so that it
 * takes the message waiting for it; Esc moves a queued message back into the box.
 */
export function Composer({
  session,
  replies,
  onStop,
  onError,
}: {
  session: Session
  replies?: Reply[]
  /** Stops Claude, when it can be stopped. */
  onStop?: () => void
  onError: (message: string) => void
}) {
  const entries = useOutbox(session.id)
  const queued = entries.find(e => e.state !== 'sending')
  const editing = !!useQuery('sessions_rewinds', { session: session.id })?.length
  const fail = (e: Error) => onError(e.message)
  const [fork, setFork] = useState<{ run: string; prompt: string; files: Attachment[] }>()
  const [reactionsDraft, setReactions] = useDraft(reactionsKey(session.id))
  const reactions = pendingOf(reactionsDraft)
  const forking = useQuery<{ state: string; summary: string | null }>('core_runs', { id: fork?.run ?? '' })?.[0]
  useEffect(() => {
    if (!fork || !forking || ['queued', 'running'].includes(forking.state)) return
    setFork(undefined)
    if (forking.state === 'success') return
    onError(forking.summary ?? 'Could not fork the chat')
    setDraft(draftKey(session.id), takeReactions(session.id, fork.prompt))
    setDraft(filesKey(session.id), fork.files.length ? JSON.stringify(fork.files) : '')
  }, [forking?.state])
  const cancelEdit = () =>
    mutate('sessions.rewind_cancel', { session: session.id }).then(() => setDraft(draftKey(session.id), ''), fail)
  const send = (typed: string, files: Attachment[], mode: SendMode) => {
    const prompt = withReactions(reactions, typed)
    if (!prompt) {
      if (queued) mutate('sessions.queue_send', { session: session.id, interject: 1 }).catch(fail)
      else if (entries.some(e => interruptible(session, e)))
        run('sessions.stop', { session: session.id, deliver: '1' }).catch(fail)
      return
    }
    if (mode === 'fork') {
      if (!replies) return
      const at = forkPoint(prompt, replies)
      if (!at) return onError('No reply to fork from')
      if (fork) return
      setDraft(draftKey(session.id), '')
      setDraft(filesKey(session.id), '')
      setReactions('')
      run('sessions.start', {
        ...withAttachments('prompt', prompt, files),
        cwd: session.cwd ?? '',
        ...(session.model && { model: session.model }),
        ...(session.effort && { effort: session.effort }),
        ...(session.backend && { backend: session.backend }),
        origin: 'me',
        fork: session.id,
        fork_at: at,
      }).then(
        run => setFork({ run, prompt, files }),
        (e: Error) => {
          setDraft(draftKey(session.id), typed)
          setReactions(JSON.stringify(reactions))
          fail(e)
        },
      )
      return
    }
    const { text, attachments = '' } = withAttachments('text', prompt, files)
    const ids = attachments.split(',')
    setDraft(draftKey(session.id), '')
    setDraft(filesKey(session.id), '')
    setReactions('')
    const message = { text: prompt, at: Date.now() }
    if (mode !== 'queue') setPending(session.id, sends => [...sends, message])
    mutate('sessions.queue_add', {
      session: session.id,
      text,
      files: JSON.stringify(files.filter(f => ids.includes(f.id))),
      interject: mode === 'queue' ? 0 : 1,
    }).catch((e: Error) => {
      setPending(session.id, sends => sends.filter(s => s !== message))
      fail(e)
    })
  }
  return (
    <MessageBox
      draft={draftKey(session.id)}
      files={filesKey(session.id)}
      placeholder="Message Claude…"
      cwd={session.cwd}
      onSend={send}
      onError={onError}
      modes={replies ? ['queue', 'fork'] : ['queue']}
      sendEmpty={reactions.length > 0}
      onKeyDown={e => {
        if (e.key !== 'Escape' || !(queued || editing)) return
        e.preventDefault()
        if (queued) unqueue(queued).catch(fail)
        else cancelEdit()
      }}
      actions={
        <>
          {KINDS.map(kind => {
            const count = reactions.filter(r => r.kind === kind).length
            const { filled, label, tone } = REACTIONS[kind]
            return (
              count > 0 && (
                <span
                  key={kind}
                  className="reaction-count"
                  data-tone={tone}
                  title={`${label} with ${count} ${count === 1 ? 'block' : 'blocks'} in this message`}
                >
                  <Icon name={filled} /> {count}
                </span>
              )
            )
          })}
          {editing && (
            <button
              type="button"
              className="ghost icon round"
              title="Cancel the edit (Esc)"
              aria-label="Cancel the edit"
              onClick={cancelEdit}
            >
              ✕
            </button>
          )}
        </>
      }
      onStop={onStop}
    />
  )
}

function PaperclipIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M13.5 7.5 8 13a3.5 3.5 0 0 1-5-5l5.5-5.5a2.3 2.3 0 0 1 3.3 3.3L6.3 11.3a1.2 1.2 0 0 1-1.7-1.7L9.5 4.7" />
    </svg>
  )
}

function StopIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
    </svg>
  )
}

function QueueIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3l2 1.5" />
    </svg>
  )
}

function SendIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
    </svg>
  )
}

export function Spinner() {
  return <span className="spinner" />
}

export function DecisionPanel({
  session,
  decision,
  onError,
}: {
  session: Session
  decision: Decision
  onError: (m: string) => void
}) {
  const answer = (value: Record<string, unknown>) =>
    mutate('sessions.decide', { id: session.id, at: decision.at, answer: JSON.stringify(value) }).catch((e: Error) =>
      onError(e.message),
    )
  const deny = () => answer({ behavior: 'deny', message: 'Denied from Switchboard' })
  const panel: CSSProperties = {
    margin: '6px 0',
    padding: 10,
    background: 'var(--raised)',
    borderRadius: 8,
  }

  if (decision.tool_name === 'AskUserQuestion') {
    const questions: Question[] = decision.tool_input.questions ?? []
    return (
      <Questions
        questions={questions}
        onError={onError}
        draft={`Questions:${session.id}:${decision.at}`}
        style={panel}
        onAnswer={answers => answer({ behavior: 'allow', updatedInput: { questions, answers } })}
      />
    )
  }
  const input =
    decision.tool_name === 'ExitPlanMode' ? decision.tool_input.plan : JSON.stringify(decision.tool_input, null, 2)
  return (
    <div style={panel}>
      <div style={{ fontWeight: 600 }}>
        {decision.tool_name === 'ExitPlanMode' ? 'Approve plan?' : `Allow ${decision.tool_name}?`}
      </div>
      <pre style={{ ...MESSAGE, whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace, monospace' }}>{input}</pre>
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="primary" onClick={() => answer({ behavior: 'allow' })}>
          Allow
        </button>
        <button className="danger" onClick={deny}>
          Deny
        </button>
      </div>
    </div>
  )
}

function OtherAnswer({
  value,
  setText,
  onError,
}: {
  value: string
  setText: (change: (current: string) => string) => void
  onError: (message: string) => void
}) {
  const box = useRef<HTMLTextAreaElement>(null)
  const mobile = useMobile()
  return (
    <div className="other-answer dictation-field">
      <textarea ref={box} rows={1} placeholder="Other…" value={value} onChange={e => setText(() => e.target.value)} />
      <DictateButton insert={speechInserter(box, setText, mobile)} onError={onError} />
    </div>
  )
}

function Questions({
  questions,
  draft,
  style,
  onAnswer,
  onError,
}: {
  questions: Question[]
  draft: string
  style: CSSProperties
  onAnswer: (answers: Record<string, string>) => void
  onError: (message: string) => void
}) {
  type Responses = { picked: Record<string, string[]>; other: Record<string, string> }
  const [saved, setSaved] = useDraft(draft)
  const parse = (text: string): Responses => (text ? JSON.parse(text) : { picked: {}, other: {} })
  const { picked, other } = parse(saved)
  const update = (change: (r: Responses) => Responses) => setSaved(text => JSON.stringify(change(parse(text))))
  const answerFor = (q: Question) => [...(picked[q.question] ?? []), other[q.question]?.trim()].filter(Boolean)
  const toggle = (q: Question, label: string) =>
    update(r => {
      const current = r.picked[q.question] ?? []
      const next = q.multiSelect
        ? current.includes(label)
          ? current.filter(l => l !== label)
          : [...current, label]
        : current.includes(label)
          ? []
          : [label]
      return { ...r, picked: { ...r.picked, [q.question]: next } }
    })
  const write = (q: Question) => (change: (current: string) => string) =>
    update(r => ({ ...r, other: { ...r.other, [q.question]: change(r.other[q.question] ?? '') } }))
  const complete = questions.every(q => answerFor(q).length > 0)
  const submit = () => {
    if (!complete) return
    onAnswer(Object.fromEntries(questions.map(q => [q.question, answerFor(q).join(', ')])))
    setSaved('')
  }
  return (
    <Region name="questions" actions={{ answer: submit }}>
      <div className="decision" style={style}>
        {questions.map(q => (
          <div key={q.question} className="question">
            <div>{q.question}</div>
            <div className="options">
              {q.options.map(o => (
                <button
                  key={o.label}
                  type="button"
                  className="option"
                  onClick={() => toggle(q, o.label)}
                  aria-pressed={(picked[q.question] ?? []).includes(o.label)}
                >
                  {o.label}
                  {o.description && <span className="description">{o.description}</span>}
                </button>
              ))}
              <OtherAnswer value={other[q.question] ?? ''} setText={write(q)} onError={onError} />
            </div>
          </div>
        ))}
        <button className="primary" style={{ width: '100%' }} disabled={!complete} onClick={submit}>
          Answer
        </button>
      </div>
    </Region>
  )
}
