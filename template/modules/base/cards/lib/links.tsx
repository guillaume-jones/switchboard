import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Ref, useQuery } from 'switchboard'
import { SearchInput } from './search'

export type RefType = {
  type: string
  module: string
  renderer: string | null
  label: string | null
  pattern: string | null
  view: string | null
  grouped: number
  sort: number
  inherits: number
}
/** A ref with what a host knows of it: its own `label`, and `title`, `status` and `tone` from `core_ref_details`. */
export type Link = {
  ref: string
  label?: string | null
  title?: string | null
  status?: string | null
  tone?: string | null
}

const CHIP_CHARS = 32
export const clip = (text: string, chars = CHIP_CHARS) =>
  text.length > chars ? `${text.slice(0, chars - 1).trimEnd()}…` : text
export const refType = (ref: string) => ref.slice(0, ref.indexOf(':'))
export const refId = (ref: string) => ref.slice(ref.indexOf(':') + 1)

/** `core_ref_types` in `sort` order. */
export function useRefTypes(): RefType[] {
  const rows = useQuery<RefType>('core_ref_types')
  return useMemo(() => [...(rows ?? [])].sort((a, b) => a.sort - b.sort), [rows])
}

/** Pasted text as a ref: the first type whose pattern matches, by `sort` (its first group, else the match, is the id), else a URL. */
export function parseRef(text: string, types: RefType[]): Link | undefined {
  for (const t of types) {
    const match = t.pattern ? text.match(new RegExp(t.pattern)) : null
    if (match) return { ref: `${t.type}:${match[1] ?? match[0]}`, label: text }
  }
  if (/^https?:\/\/\S+$/.test(text)) return { ref: `url:${text}`, label: hostname(text) }
}

const hostname = (url: string) => {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

/** Links by type, in `sort` order; a type no module declares comes last. */
export function byType<T extends Link>(links: T[], types: RefType[]) {
  const known = (type: string) => types.findIndex(t => t.type === type)
  const names = [...new Set(links.map(l => refType(l.ref)))].sort(
    (a, b) => (known(a) + 1 || Infinity) - (known(b) + 1 || Infinity),
  )
  return names.map(name => {
    const type = types.find(t => t.type === name)
    return { name, type, label: type?.label ?? name, links: links.filter(l => refType(l.ref) === name) }
  })
}

const SUGGESTIONS = 12
const words = (text: string) => new Set(text.toLowerCase().match(/[a-z]+-\d+|[a-z0-9]{3,}/g))

/**
 * Candidates sharing words with `context` first, each shared word weighted by how few candidates contain it, so
 * identifiers and distinctive words count and common ones barely do; ties keep the query's most-recent-first order.
 */
const rankByContext = (candidates: Link[], context: string) => {
  const wanted = words(context)
  const tokens = candidates.map(c => words(`${c.label ?? ''} ${c.title ?? ''}`))
  const counts = new Map<string, number>()
  for (const set of tokens) for (const w of set) if (wanted.has(w)) counts.set(w, (counts.get(w) ?? 0) + 1)
  const score = (set: Set<string>) => [...set].reduce((sum, w) => sum + (counts.has(w) ? 1 / counts.get(w)! : 0), 0)
  const scores = new Map(candidates.map((c, i) => [c, score(tokens[i])]))
  return [...candidates].sort((a, b) => scores.get(b)! - scores.get(a)!)
}

/**
 * One box for every kind of link: `ui.refs` (the details of every module's refs, but muted ones, read while the box has
 * focus) ranked by `rankByContext` and narrowed by every typed word, and pasted text offered as a ref of its own (`parseRef`).
 */
export function LinkPicker({
  context,
  linked,
  onPick,
}: {
  context: string
  linked: string[]
  onPick: (link: Link) => void
}) {
  const [text, setText] = useState('')
  const [focused, setFocused] = useState(false)
  const types = useRefTypes()
  const pasted = parseRef(text.trim(), types)
  const all = useQuery<Link>('ui.refs', { text: '', limit: focused ? 500 : 0 })
  const ranked = useMemo(
    () =>
      rankByContext(
        (all ?? []).filter(c => !linked.includes(c.ref)),
        context,
      ),
    [all, linked.join(), context],
  )
  const typed = text.toLowerCase().split(/\s+/).filter(Boolean)
  const found = pasted
    ? []
    : ranked.filter(c => typed.every(w => (c.title ?? '').toLowerCase().includes(w))).slice(0, SUGGESTIONS)
  const candidates: Link[] = [...(pasted && !linked.includes(pasted.ref) ? [pasted] : []), ...found]
  const name = (ref: string) => types.find(t => t.type === refType(ref))?.label ?? refType(ref)
  const options: Option[] = candidates.map(c => ({
    key: c.ref,
    badge: c === pasted ? `Add ${name(c.ref)}` : name(c.ref),
    tone: c.tone ?? undefined,
    label: c.title ?? c.label ?? undefined,
  }))

  return (
    <Combobox
      text={text}
      onText={setText}
      placeholder="Search or paste a link"
      options={options}
      onFocus={setFocused}
      onPick={option => {
        onPick(candidates.find(c => c.ref === option.key)!)
        setText('')
      }}
    />
  )
}

export const PLAIN: CSSProperties = { color: 'inherit', textDecoration: 'none' }

/** One ref as its type's chip, or several as a badge opening a menu of them. */
export function LinkChip({ links, tone, children }: { links: Link[]; tone?: string | null; children?: ReactNode }) {
  const [menu, setMenu] = useState<CSSProperties>()
  if (links.length === 0) return null
  if (links.length === 1) return <Ref {...links[0]} context="chip" />
  return (
    <>
      <button
        className="badge"
        data-tone={tone ?? undefined}
        aria-expanded={!!menu}
        onClick={e => {
          e.stopPropagation()
          const { top, bottom, left, right } = e.currentTarget.getBoundingClientRect()
          const opensLeft = left > window.innerWidth / 2
          const opensUp = bottom > window.innerHeight / 2
          setMenu(
            menu
              ? undefined
              : {
                  ...(opensLeft ? { right: window.innerWidth - right, left: 'auto' } : { left }),
                  ...(opensUp ? { bottom: window.innerHeight - top + 4, top: 'auto' } : { top: bottom + 4 }),
                  maxWidth: (opensLeft ? right : window.innerWidth - left) - 8,
                  maxHeight: `min(70dvh, ${(opensUp ? top : window.innerHeight - bottom) - 12}px)`,
                },
          )
        }}
      >
        {children} ▾
      </button>
      {menu && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 4 }}
            onClick={e => {
              e.stopPropagation()
              setMenu(undefined)
            }}
          />
          <div
            className="folder-list menu fade-in"
            role="menu"
            style={{ position: 'fixed', ...menu }}
            onClickCapture={() => setMenu(undefined)}
          >
            {links.map(l => (
              <Ref key={l.ref} {...l} context="menu" />
            ))}
          </div>
        </>
      )}
    </>
  )
}

/** Links by type: a chip per ref, and a menu chip per `grouped` type with several, labelled with its count. */
export function LinkChips({ links, types }: { links: Link[]; types: RefType[] }) {
  return (
    <>
      {byType(links, types).flatMap(({ name, type, label, links }) =>
        type?.grouped && links.length > 1 ? (
          <LinkChip key={name} links={links}>
            {links.length} {label}
          </LinkChip>
        ) : (
          links.map(l => <LinkChip key={l.ref} links={[l]} />)
        ),
      )}
    </>
  )
}

const DROPDOWN = { top: 'calc(100% + 4px)', bottom: 'auto', maxHeight: 220 } as const
export type Option = { key: string; badge: string; tone?: string; label?: string }

/** A text box whose options float over what follows it; `.todo-row:focus-within` stops the row clipping them. */
function Combobox({
  text,
  onText,
  placeholder,
  options,
  onFocus,
  onPick,
}: {
  text: string
  onText: (text: string) => void
  placeholder: string
  options: Option[]
  onFocus: (focused: boolean) => void
  onPick: (option: Option) => void
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const shown = open && options.length > 0
  const pick = (option: Option) => {
    onPick(option)
    setActive(0)
  }

  return (
    <div style={{ position: 'relative', flex: '1 1 160px', minWidth: 0 }}>
      <SearchInput
        value={text}
        placeholder={placeholder}
        aria-label={placeholder}
        role="combobox"
        aria-expanded={shown}
        autoComplete="off"
        style={{ width: '100%' }}
        onClear={() => onText('')}
        onFocus={() => {
          setOpen(true)
          onFocus(true)
        }}
        onBlur={() => {
          setOpen(false)
          onFocus(false)
        }}
        onChange={e => {
          onText(e.target.value)
          setActive(0)
          setOpen(true)
        }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
            if (options.length) setActive(i => (i + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
          } else if (e.key === 'Enter' && shown) {
            e.preventDefault()
            pick(options[Math.min(active, options.length - 1)])
          } else if (e.key === 'Escape') {
            e.stopPropagation()
            setOpen(false)
          }
        }}
      />
      {shown && (
        <div className="folder-list fade-in" role="listbox" style={DROPDOWN}>
          {options.map((option, i) => (
            <button
              key={option.key}
              role="option"
              aria-selected={i === active}
              onMouseDown={e => {
                e.preventDefault()
                pick(option)
              }}
              onMouseEnter={() => setActive(i)}
            >
              <span className="badge" data-tone={option.tone}>
                {option.badge}
              </span>
              {option.label && <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{option.label}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
