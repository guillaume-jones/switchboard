import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { run, useQuery } from 'switchboard'
import { Icon } from 'base/lib/icons'
import { short, Spinner } from './sessions'

const REFRESH_EVERY = 2500
const MORE_COMMITS = 50
const CHUNK = 60
const LINE = 19
const SHORT_LINE = 30
const MAX_HANG = 24
const DRAW_AHEAD = '1200px 0px'
const COLLAPSE_OVER = 1500

type Commit = { sha: string; at: string; author: string; subject: string }
type Worktree = {
  root: string
  branch: string | null
  changes: number
  base: string | null
  rev: string | null
  first_at: string | null
  last_at: string | null
  wrote_at: string | null
  error: string | null
  commits: string
}
type FileDiff = {
  path: string
  old: string | null
  status: 'added' | 'deleted' | 'renamed' | 'modified'
  binary: boolean
  adds: number
  dels: number
  hunks: string
  cut: number
}
type Line = { type: string; number?: number; text: string; mark?: [number, number] }

/** What the user picked per chat, kept while its Diff tab is unmounted. */
const picks = new Map<string, { root?: string; revs: Record<string, string> }>()

const name = (path: string) => path.slice(path.lastIndexOf('/') + 1)

const AGES: [string, number][] = [
  ['y', 31536000],
  ['mo', 2592000],
  ['d', 86400],
  ['h', 3600],
  ['m', 60],
]
const age = (seconds: number) => {
  const past = Date.now() / 1000 - seconds
  const [unit, size] = AGES.find(([, size]) => past >= size) ?? ['', 0]
  return size ? `${Math.floor(past / size)}${unit}` : 'now'
}

/** Wrapped lines continue two columns right of their own indentation. Short lines, which never wrap, skip it. */
const hang = (text: string) => {
  if (text.length < SHORT_LINE) return
  const columns = [.../^\s*/.exec(text)![0]].reduce((sum, c) => sum + (c === '\t' ? 4 : 1), 2)
  return { '--hang': `${Math.min(columns, MAX_HANG)}ch` } as CSSProperties
}

const WORD = /[\w\ud800-\udfff]/

/** The part of two versions of a line that differs, widened to whole words; none when they have little in common. */
function markChange(a: Line, b: Line) {
  const [x, y] = [a.text, b.text]
  const shorter = Math.min(x.length, y.length)
  let start = 0
  while (start < shorter && x[start] === y[start]) start++
  let end = 0
  while (end < shorter - start && x.at(-1 - end) === y.at(-1 - end)) end++
  if (x.slice(0, start).trim().length + end < Math.max(x.trim().length, y.trim().length) * 0.3) return
  while (start > 0 && WORD.test(x[start - 1])) start--
  while (end > 0 && WORD.test(x[x.length - end])) end--
  a.mark = [start, x.length - end]
  b.mark = [start, y.length - end]
}

function parseLines(hunks: string) {
  const lines: Line[] = []
  let before = 0
  let after = 0
  for (const raw of hunks.split('\n')) {
    const type = raw[0]
    const text = raw.slice(1).replace(/\r$/, '')
    if (type === '@') {
      const [, from, to, context] = /^@@ -(\d+)\S* \+(\d+)\S* @@ ?(.*)/.exec(raw) ?? []
      before = Number(from)
      after = Number(to)
      if (lines.length || after > 1) lines.push({ type, text: context ?? '' })
    } else if (type === '-') lines.push({ type, number: before++, text })
    else if (type === '+') lines.push({ type, number: after++, text })
    else if (type === ' ') {
      before++
      lines.push({ type, number: after++, text })
    } else if (type === '\\') lines.push({ type, text: 'No newline at end of file' })
  }
  for (let i = 0; i < lines.length;) {
    let added = i
    while (lines[added]?.type === '-') added++
    let end = added
    while (lines[end]?.type === '+') end++
    if (added > i && end - added === added - i)
      for (let k = 0; k < added - i; k++) markChange(lines[i + k], lines[added + k])
    i = Math.max(end, i + 1)
  }
  return lines
}

type Watch = (element: Element, onNear: (near: boolean) => void) => () => void
const Near = createContext<Watch>(() => () => {})

function useNear(): Watch {
  const [watch] = useState((): Watch => {
    const watched = new Map<Element, (near: boolean) => void>()
    let observer: IntersectionObserver | undefined
    return (element, onNear) => {
      observer ??= new IntersectionObserver(
        seen => seen.forEach(entry => watched.get(entry.target)?.(entry.isIntersecting)),
        { root: element.closest('.diff-files'), rootMargin: DRAW_AHEAD },
      )
      watched.set(element, onNear)
      observer.observe(element)
      return () => {
        watched.delete(element)
        observer?.unobserve(element)
        if (watched.size) return
        observer?.disconnect()
        observer = undefined
      }
    }
  })
  return watch
}

/** Lines drawn only while near the viewport, else an empty box of their last or estimated height. */
const Chunk = memo(function Chunk({ lines }: { lines: Line[] }) {
  const watch = useContext(Near)
  const box = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const height = useRef(lines.length * LINE)
  useEffect(
    () =>
      watch(box.current!, next => {
        if (!next && box.current?.childElementCount) height.current = box.current.offsetHeight
        setNear(next)
      }),
    [watch],
  )
  useLayoutEffect(() => {
    const element = box.current
    const scroller = element?.closest('.diff-files')
    if (!near || !element || !scroller) return
    const grown = element.offsetHeight - height.current
    height.current = element.offsetHeight
    if (grown && element.getBoundingClientRect().top < scroller.getBoundingClientRect().top) scroller.scrollTop += grown
  }, [near])
  return (
    <div ref={box} style={near ? undefined : { height: height.current }}>
      {near &&
        lines.map(({ type, number, text, mark }, i) => (
          <div key={i} className="diff-line" data-type={type} data-number={number} style={hang(text)}>
            {mark ? (
              <>
                {text.slice(0, mark[0])}
                <mark>{text.slice(...mark)}</mark>
                {text.slice(mark[1])}
              </>
            ) : (
              text
            )}
          </div>
        ))}
    </div>
  )
})

const FileSection = memo(function FileSection({
  path,
  old,
  status,
  binary,
  adds,
  dels,
  hunks,
  cut,
  open,
  onToggle,
}: FileDiff & { open: boolean; onToggle: (path: string, open: boolean) => void }) {
  const section = useRef<HTMLElement>(null)
  const { chunks, digits } = useMemo(() => {
    const lines = open ? parseLines(hunks) : []
    return {
      chunks: Array.from({ length: Math.ceil(lines.length / CHUNK) }, (_, i) =>
        lines.slice(i * CHUNK, (i + 1) * CHUNK),
      ),
      digits: String(lines.reduce((most, line) => Math.max(most, line.number ?? 0), 0)).length,
    }
  }, [hunks, open])
  const folder = path.slice(0, path.lastIndexOf('/') + 1)
  const note = binary
    ? 'Binary or over 1 MB'
    : cut
      ? `${cut.toLocaleString()} more lines not shown`
      : !hunks && (status === 'renamed' ? 'Renamed without changes' : 'No text changes')
  return (
    <section ref={section} className="diff-file" style={{ '--digits': digits } as CSSProperties}>
      <button
        className="diff-file-head"
        aria-expanded={open}
        title={old ? `${old} → ${path}` : path}
        onClick={() => {
          const scroller = section.current?.closest('.diff-files')
          if (open && scroller && section.current!.getBoundingClientRect().top < scroller.getBoundingClientRect().top)
            section.current!.scrollIntoView()
          onToggle(path, !open)
        }}
      >
        <Icon name={open ? 'chevron-down' : 'chevron-right'} />
        <span className="diff-file-name">{name(path)}</span>
        <span className="diff-file-folder ellipsis">
          <bdi>{folder}</bdi>
        </span>
        {status !== 'modified' && <span className="diff-status">{status}</span>}
        <Counts adds={adds} dels={dels} />
      </button>
      {open && (
        <>
          {chunks.map((lines, i) => (
            <Chunk key={i} lines={lines} />
          ))}
          {note && <div className="diff-note">{note}</div>}
        </>
      )}
    </section>
  )
})

const Counts = ({ adds, dels }: { adds: number; dels: number }) => (
  <span className="diff-counts">
    {adds > 0 && <span data-type="+">+{adds.toLocaleString()}</span>}
    {dels > 0 && <span data-type="-">−{dels.toLocaleString()}</span>}
  </span>
)

/** A diff's files stacked in one scroller. Files of over 1500 changed lines start collapsed. */
function Files({ files, title, onRefresh }: { files: FileDiff[]; title: string; onRefresh: () => void }) {
  const [every, setEvery] = useState<boolean>()
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [toggle] = useState(() => (path: string, open: boolean) => setToggled(all => ({ ...all, [path]: open })))
  const watch = useNear()
  const isOpen = (file: FileDiff) => toggled[file.path] ?? every ?? file.adds + file.dels <= COLLAPSE_OVER
  const anyOpen = files.some(isOpen)
  return (
    <>
      <div className="diff-summary">
        <span className="ellipsis" title={title}>
          {title}
        </span>
        <span style={{ flex: 'none' }}>{files.length === 1 ? '1 file' : `${files.length} files`}</span>
        <Counts adds={files.reduce((sum, f) => sum + f.adds, 0)} dels={files.reduce((sum, f) => sum + f.dels, 0)} />
        <button
          className="ghost icon small"
          title={anyOpen ? 'Collapse all files' : 'Expand all files'}
          aria-label={anyOpen ? 'Collapse all files' : 'Expand all files'}
          onClick={() => {
            setEvery(!anyOpen)
            setToggled({})
          }}
        >
          <Icon name={anyOpen ? 'fold' : 'unfold'} size={14} />
        </button>
        <button className="ghost icon small" title="Refresh" aria-label="Refresh" onClick={onRefresh}>
          <Icon name="sync" size={14} />
        </button>
      </div>
      <Near.Provider value={watch}>
        <div className="diff-files">
          {files.map(file => (
            <FileSection key={file.path} {...file} open={isOpen(file)} onToggle={toggle} />
          ))}
          {!files.length && <div className="empty">No changes</div>}
        </div>
      </Near.Provider>
    </>
  )
}

/** Buttons in one row that scrolls sideways, also with a mouse wheel, and keeps the `selected` one in view. */
function Strip({ label, selected, children }: { label: string; selected?: string; children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const row = strip.current
    const button = row?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!row || !button) return
    const { offsetLeft: left, offsetWidth: width } = button
    if (left < row.scrollLeft || left + width > row.scrollLeft + row.clientWidth)
      row.scrollLeft = left - (row.clientWidth - width) / 2
  }, [selected])
  return (
    <div
      ref={strip}
      className="diff-strip"
      role="group"
      aria-label={label}
      onWheel={e => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY
      }}
    >
      {children}
    </div>
  )
}

/**
 * Diffs of the git worktrees a chat and its subagents worked in: a tab per worktree, its uncommitted changes and latest
 * commits in a row, and the picked one's files below. Shows the last worktree written in, and its uncommitted changes,
 * else its last commit, until another is picked. Read again as `activity` changes, at most every 2.5 s.
 */
export const Diff = memo(function Diff({ session, activity }: { session: string; activity: string }) {
  const rows = useQuery<Worktree>('diffs_worktrees', { session })
  const checked = !!useQuery('diffs_checks', { session })?.length
  const subagents = useQuery<{ updated_at: string | null }>('sessions_subagents', { session })
  const [picked, setPicked] = useState(() => picks.get(session) ?? { revs: {} })
  const pick = (root: string, rev?: string) => {
    const next = { root, revs: rev ? { ...picked.revs, [root]: rev } : picked.revs }
    picks.set(session, next)
    setPicked(next)
  }
  const [error, setError] = useState('')

  const worktrees = useMemo(() => {
    const idle = (w: Worktree) => Number(!w.wrote_at && !w.changes)
    return (rows ?? []).toSorted(
      (a, b) => idle(a) - idle(b) || (a.first_at ?? '').localeCompare(b.first_at ?? '') || a.root.localeCompare(b.root),
    )
  }, [rows])
  const first = useRef<string>(undefined)
  const latest = (a: Worktree, b: Worktree) =>
    (b.wrote_at ?? '').localeCompare(a.wrote_at ?? '') || (b.last_at ?? '').localeCompare(a.last_at ?? '')
  const current =
    worktrees.find(w => w.root === picked.root) ??
    worktrees.find(w => w.root === first.current) ??
    worktrees.toSorted(latest)[0]
  first.current = current?.root
  const root = current?.root ?? ''

  const commits = useMemo<Commit[]>(() => JSON.parse(current?.commits ?? '[]'), [current?.commits])
  const wanted = picked.revs[root]
  const known = wanted === 'work' ? !!current?.changes : commits.some(c => c.sha === wanted)
  const rev = (known ? wanted : current?.rev) ?? ''
  const base = current?.base ? commits.findIndex(c => c.sha === current.base) : -1

  const patch = useQuery<{ hash: string; files: string }>('diffs.patch', { root, rev })?.[0]
  const files = useMemo<FileDiff[] | undefined>(() => patch && JSON.parse(patch.files), [patch?.hash, root, rev])

  const target = useRef({ root, rev: known ? wanted : '' })
  target.current = { root, rev: known ? wanted : '' }
  const refreshedAt = useRef(0)
  const refresh = (args: { all?: boolean; commits?: number } = {}) => {
    refreshedAt.current = Date.now()
    const { root, rev } = target.current
    run('diffs.refresh', {
      session,
      ...(root && { root }),
      ...(rev && { rev }),
      ...(args.commits && { commits: args.commits }),
      ...(args.all && { all: 1 }),
    }).then(
      () => setError(''),
      (e: Error) => setError(e.message),
    )
  }

  useEffect(() => {
    refresh({ all: true })
    const onFocus = () => refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [session])
  const opened = useRef(picked)
  useEffect(() => {
    if (picked !== opened.current) refresh()
  }, [picked])
  const stamp = `${activity} ${subagents?.reduce((last, s) => (s.updated_at && s.updated_at > last ? s.updated_at : last), '')}`
  const seen = useRef(stamp)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    if (seen.current === stamp || timer.current) return
    timer.current = setTimeout(
      () => {
        timer.current = undefined
        seen.current = stamp
        if (!document.hidden) refresh()
      },
      Math.max(500, refreshedAt.current + REFRESH_EVERY - Date.now()),
    )
  }, [stamp])
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      timer.current = undefined
    },
    [],
  )

  if (!current)
    return (
      <div className="empty">
        {error || (checked && rows ? 'This chat has not worked in a git folder yet' : <Spinner />)}
      </div>
    )
  const repeated = (w: Worktree) => worktrees.some(other => other !== w && name(other.root) === name(w.root))
  const enclosing = (w: Worktree) =>
    worktrees.filter(other => w.root.startsWith(`${other.root}/`)).toSorted((a, b) => b.root.length - a.root.length)[0]
      ?.root ?? w.root.slice(0, w.root.lastIndexOf('/'))
  const shown = commits.find(c => c.sha === rev)
  return (
    <div className="diff-view">
      <Strip label="Worktrees" selected={root}>
        {worktrees.map(w => (
          <button
            key={w.root}
            className="diff-root ghost"
            aria-pressed={w === current}
            title={`${short(w.root)}\n${w.branch ?? 'detached'}`}
            onClick={() => pick(w.root)}
          >
            <Icon name="git-branch" />
            <span className="ellipsis">
              {name(w.root)}
              {repeated(w) && <span className="diff-dim"> in {name(enclosing(w))}</span>}
            </span>
            {w.changes > 0 && <span className="diff-badge">{w.changes}</span>}
          </button>
        ))}
      </Strip>
      <Strip label="Changes" selected={`${root} ${rev}`}>
        {current.changes > 0 && (
          <button className="diff-commit ghost" aria-pressed={rev === 'work'} onClick={() => pick(root, 'work')}>
            <span>Uncommitted</span>
            <span className="diff-dim">{current.changes === 1 ? '1 file' : `${current.changes} files`}</span>
          </button>
        )}
        {commits.map((c, i) => (
          <button
            key={c.sha}
            className="diff-commit ghost"
            data-base={i === base || undefined}
            aria-pressed={c.sha === rev}
            title={`${c.subject}\n${c.author}, ${new Date(Number(c.at) * 1000).toLocaleString()}`}
            onClick={() => pick(root, c.sha)}
          >
            <span className="ellipsis">{c.subject}</span>
            <span className="diff-dim">
              {c.sha.slice(0, 7)} · {age(Number(c.at))}
            </span>
          </button>
        ))}
        {commits.length > 0 && commits.length % MORE_COMMITS === 0 && (
          <button className="diff-commit ghost" onClick={() => refresh({ commits: commits.length + MORE_COMMITS })}>
            Older
          </button>
        )}
      </Strip>
      {(error || current.error) && <div className="diff-error">{error || current.error}</div>}
      {files ? (
        <Files
          key={`${root} ${rev}`}
          files={files}
          title={shown?.subject ?? current.branch ?? 'Uncommitted'}
          onRefresh={() => refresh({ all: true })}
        />
      ) : (
        <div className="empty">{rev ? <Spinner /> : 'No commits yet'}</div>
      )}
    </div>
  )
})
