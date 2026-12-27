import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { run, useQuery } from 'switchboard'
import { Icon } from 'base/lib/icons'
import { IMAGE } from 'base/lib/markdown'
import { short, Spinner } from './sessions'

const REFRESH_EVERY = 2500
const MORE_COMMITS = 50
const CHUNK = 60
const LINE = 19
const SHORT_LINE = 30
const MAX_HANG = 24
const MAX_LINE = 2000
const COLUMN = 7.25
const DRAW_AHEAD = '1200px 0px'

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
  /** For an image, the blob ids of its two versions. */
  image?: { before: string | null; after: string | null }
}
type Blob = {
  data: string
  type: string | null
  bytes: number | null
  width: number | null
  height: number | null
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

/** Columns by which a wrapped line's continuation is indented: two more than the line itself. */
const hang = (text: string) => {
  let columns = 2
  for (let i = 0; columns < MAX_HANG && (text[i] === ' ' || text[i] === '\t'); i++) columns += text[i] === '\t' ? 4 : 1
  return Math.min(columns, MAX_HANG)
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
    const text =
      raw.length > MAX_LINE
        ? `${raw.slice(1, MAX_LINE)}… ${(raw.length - MAX_LINE).toLocaleString()} more characters`
        : raw.slice(1, raw.endsWith('\r') ? -1 : undefined)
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

type Box = { lines: Line[]; drawn: boolean }
type Drawing = { show: (body: HTMLElement, hunks: string) => void; clear: (body: HTMLElement) => void }

const drawLine = ({ type, number, text, mark }: Line) => {
  const line = document.createElement('div')
  line.className = 'diff-line'
  line.dataset.type = type
  if (number) line.dataset.number = String(number)
  if (text.length > SHORT_LINE) line.style.setProperty('--hang', `${hang(text)}ch`)
  if (mark) {
    const changed = document.createElement('mark')
    changed.textContent = text.slice(...mark)
    line.append(text.slice(0, mark[0]), changed, text.slice(mark[1]))
  } else line.textContent = text
  return line
}

/**
 * Draws lines straight into the page, not through React: a file is parsed once near the viewport, into boxes of `CHUNK`
 * lines filled only while near it. Until then its height is estimated, and its title doesn't stick.
 * Each batch of boxes is written first and measured once after, and boxes that grew above the viewport scroll it along.
 */
function createDrawing(): Drawing {
  const boxes = new Map<Element, Box>()
  const files = new Map<Element, { hunks: string; parsed: boolean }>()
  let observer: IntersectionObserver | undefined
  let scroller: HTMLElement | null = null
  let columns = 80

  const fill = (element: Element, box: Box) => {
    const drawn = document.createDocumentFragment()
    for (const line of box.lines) drawn.append(drawLine(line))
    element.replaceChildren(drawn)
    ;(element as HTMLElement).style.height = ''
    box.drawn = true
  }
  const estimate = (lines: Line[]) =>
    lines.reduce((rows, { type, text }) => {
      if (type === '@' || text.length <= columns) return rows + 1
      return rows + 1 + Math.ceil((text.length - columns) / Math.max(10, columns - hang(text)))
    }, 0) * LINE

  const drop = (element: Element) => {
    boxes.delete(element)
    observer?.unobserve(element)
  }
  const split = (body: HTMLElement, hunks: string) => {
    const lines = parseLines(hunks)
    const last = lines.findLast(line => line.number)?.number ?? 0
    body.style.setProperty('--digits', String(String(last).length))
    body.style.height = ''
    const count = Math.ceil(lines.length / CHUNK)
    while (body.childElementCount > count) {
      drop(body.lastElementChild!)
      body.lastElementChild!.remove()
    }
    for (let i = 0; i < count; i++) {
      const part = lines.slice(i * CHUNK, (i + 1) * CHUNK)
      const existing = body.children[i] as HTMLElement | undefined
      const box = existing && boxes.get(existing)
      if (box?.drawn) {
        box.lines = part
        fill(existing!, box)
        continue
      }
      const element = existing ?? document.createElement('div')
      element.style.height = `${estimate(part)}px`
      boxes.set(element, { lines: part, drawn: false })
      if (existing) continue
      element.className = 'diff-box'
      body.append(element)
      observer?.observe(element)
    }
  }

  const onSeen = (entries: IntersectionObserverEntry[]) => {
    const top = scroller?.getBoundingClientRect().top ?? 0
    const resized: { element: Element; before: number; above: boolean }[] = []
    for (const { target, isIntersecting, boundingClientRect } of entries) {
      const file = files.get(target)
      const box = boxes.get(target)
      const change = { element: target, before: boundingClientRect.height, above: boundingClientRect.top < top }
      if (file) {
        target.parentElement?.toggleAttribute('data-near', isIntersecting)
        if (!isIntersecting || file.parsed) continue
        split(target as HTMLElement, file.hunks)
        file.parsed = true
        resized.push(change)
      } else if (box && box.drawn !== isIntersecting) {
        if (isIntersecting) {
          fill(target, box)
          resized.push(change)
        } else {
          box.drawn = false
          target.replaceChildren()
          ;(target as HTMLElement).style.height = `${boundingClientRect.height}px`
        }
      }
    }
    let grown = 0
    for (const { element, before, above } of resized)
      if (above) grown += element.getBoundingClientRect().height - before
    if (scroller && Math.abs(grown) >= 1) scroller.scrollTop += grown
  }

  return {
    show(body, hunks) {
      if (!observer) {
        scroller = body.closest<HTMLElement>('.diff-files')
        observer = new IntersectionObserver(onSeen, { root: scroller, rootMargin: DRAW_AHEAD })
        columns = Math.max(20, Math.floor(((scroller?.clientWidth ?? 600) - 70) / COLUMN))
      }
      const file = files.get(body)
      if (file?.parsed) return split(body, hunks)
      let rows = 0
      for (let at = 0; at >= 0; at = hunks.indexOf('\n', at + 1)) rows++
      body.style.height = `${rows * LINE}px`
      files.set(body, { hunks, parsed: false })
      if (!file) observer.observe(body)
    },
    clear(body) {
      for (const element of body.children) drop(element)
      body.replaceChildren()
      files.delete(body)
      observer?.unobserve(body)
      if (files.size) return
      observer?.disconnect()
      observer = undefined
    },
  }
}

const Drawer = createContext<Drawing>(createDrawing())

/** A file's lines; when `hunks` changes, only the boxes on screen are redrawn. */
const Lines = memo(function Lines({ hunks }: { hunks: string }) {
  const drawing = useContext(Drawer)
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => drawing.show(body.current!, hunks), [drawing, hunks])
  useLayoutEffect(() => {
    const element = body.current!
    return () => drawing.clear(element)
  }, [drawing])
  return <div ref={body} className="diff-lines" />
})

/** Starts a command while what it stores is `missing`, and returns its error if it fails. */
function useLoad(command: string, args: Record<string, string>, missing: boolean) {
  const [runId, setRunId] = useState('')
  const [error, setError] = useState('')
  const failed = useQuery<{ state: string; summary: string | null }>('core_runs', { id: runId })?.[0]
  const key = JSON.stringify(args)
  useEffect(() => {
    setRunId('')
    setError('')
    if (missing) run(command, JSON.parse(key)).then(setRunId, (e: Error) => setError(e.message))
  }, [command, key, missing])
  return error || (failed?.state === 'failure' ? failed.summary || 'Could not load this' : '')
}

/** One version of a changed image, read by `diffs.image` once near the viewport, in a box of fixed height. */
function ImageVersion({ root, path, id, label }: { root: string; path: string; id: string; label: string }) {
  const box = useRef<HTMLElement>(null)
  const [near, setNear] = useState(false)
  const [size, setSize] = useState('')
  const rows = useQuery<Blob>('diffs.blob', { id: near ? id : '' })
  const error = useLoad('diffs.image', { root, path, id }, near && rows?.length === 0)
  useEffect(() => {
    const observer = new IntersectionObserver(
      seen => {
        if (!seen.some(entry => entry.isIntersecting)) return
        setNear(true)
        observer.disconnect()
      },
      { root: box.current!.closest('.diff-files'), rootMargin: DRAW_AHEAD },
    )
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])
  const blob = near ? rows?.[0] : undefined
  const type = blob?.type ?? IMAGE.exec(path)?.[1].toLowerCase().replace('jpg', 'jpeg').replace('svg', 'svg+xml')
  return (
    <figure ref={box} data-label={label}>
      <figcaption>
        {label}
        <span className="diff-dim">
          {blob?.bytes ? `${blob.width} × ${blob.height}, ${Math.round(blob.bytes / 1e6)} MB, shown compressed` : size}
        </span>
      </figcaption>
      <div>
        {blob ? (
          <img
            src={`data:image/${type};base64,${blob.data}`}
            alt={`${label}: ${name(path)}`}
            onLoad={e => setSize(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)}
          />
        ) : (
          error || <Spinner />
        )}
      </div>
    </figure>
  )
}

const FileSection = memo(function FileSection({
  path,
  old,
  status,
  binary,
  adds,
  dels,
  hunks,
  cut,
  root,
  before,
  after,
  open,
  onToggle,
}: Omit<FileDiff, 'image'> & {
  root: string
  before?: string | null
  after?: string | null
  open: boolean
  onToggle: (path: string, open: boolean) => void
}) {
  const section = useRef<HTMLElement>(null)
  const folder = path.slice(0, path.lastIndexOf('/') + 1)
  const image = !!(before || after)
  const note = image
    ? ''
    : binary
      ? 'Binary or over 1 MB'
      : cut
        ? `${cut.toLocaleString()} more lines not shown`
        : !hunks && (status === 'renamed' ? 'Renamed without changes' : 'No text changes')
  return (
    <section ref={section} className="diff-file">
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
          {hunks && <Lines hunks={hunks} />}
          {image && (
            <div className="diff-images">
              {before && (
                <ImageVersion root={root} path={old ?? path} id={before} label={after ? 'Before' : 'Deleted'} />
              )}
              {after && <ImageVersion root={root} path={path} id={after} label={before ? 'After' : 'Added'} />}
            </div>
          )}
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

/** A diff's files stacked in one scroller. */
function Files({
  root,
  files,
  title,
  onRefresh,
}: {
  root: string
  files: FileDiff[]
  title: string
  onRefresh: () => void
}) {
  const [every, setEvery] = useState<boolean>()
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [toggle] = useState(() => (path: string, open: boolean) => setToggled(all => ({ ...all, [path]: open })))
  const [drawing] = useState(createDrawing)
  const isOpen = (file: { path: string }) => toggled[file.path] ?? every ?? true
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
      <Drawer.Provider value={drawing}>
        <div className="diff-files">
          {files.map(({ image, ...file }) => (
            <FileSection
              key={file.path}
              {...file}
              root={root}
              before={image?.before}
              after={image?.after}
              open={isOpen(file)}
              onToggle={toggle}
            />
          ))}
          {!files.length && <div className="empty">No changes</div>}
        </div>
      </Drawer.Provider>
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

  const patches = useQuery<{ hash: string; files: string }>('diffs.patch', { root, rev })
  const patch = patches?.[0]
  const unread = useLoad('diffs.show', { root, rev }, patches?.length === 0 && rev !== '' && rev !== 'work')
  const files = useMemo<FileDiff[] | undefined>(() => patch && JSON.parse(patch.files), [patch?.hash, root, rev])

  const target = useRef({ root, commits: commits.length })
  target.current = { root, commits: commits.length }
  const refreshedAt = useRef(0)
  const refresh = (args: { all?: boolean; commits?: number } = {}) => {
    refreshedAt.current = Date.now()
    run('diffs.refresh', {
      session,
      ...(target.current.root && { root: target.current.root }),
      commits: args.commits ?? target.current.commits,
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
  const opened = useRef(picked.root)
  useEffect(() => {
    if (picked.root !== opened.current) refresh()
    opened.current = picked.root
  }, [picked.root])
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
      {worktrees.length > 1 && (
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
      )}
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
          root={root}
          files={files}
          title={shown?.subject ?? current.branch ?? 'Uncommitted'}
          onRefresh={() => refresh({ all: true })}
        />
      ) : (
        <div className="empty">{unread || (rev ? <Spinner /> : 'No commits yet')}</div>
      )}
    </div>
  )
})
