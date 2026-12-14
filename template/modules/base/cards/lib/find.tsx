import { useEffect, useState, type RefObject } from 'react'
import { Icon } from './icons'
import { SearchInput } from './search'

const MIN_SEARCH = 2
const SEARCH_DEBOUNCE = 120

/**
 * Highlights a text's matches under `root`, searched again when `deps` change. Enter steps down and Shift+Enter up, or
 * the reverse with `upward`, which also starts at the last match.
 */
export function FindBar({
  root,
  deps,
  label,
  upward,
  onClose,
}: {
  root: RefObject<HTMLElement | null>
  deps: unknown[]
  label: string
  upward?: boolean
  onClose: () => void
}) {
  const [text, setText] = useState('')
  const [ranges, setRanges] = useState<Range[]>([])
  const [current, setCurrent] = useState(0)

  useEffect(() => {
    const needle = text.trim().toLowerCase()
    const search = () => {
      const found: Range[] = []
      const walker =
        root.current && needle.length >= MIN_SEARCH
          ? document.createTreeWalker(root.current, NodeFilter.SHOW_TEXT)
          : undefined
      for (let node = walker && walker.nextNode(); node; node = walker!.nextNode()) {
        const value = node.nodeValue!.toLowerCase()
        for (let at = value.indexOf(needle); at >= 0; at = value.indexOf(needle, at + needle.length)) {
          const range = new Range()
          range.setStart(node, at)
          range.setEnd(node, at + needle.length)
          found.push(range)
        }
      }
      setRanges(found)
      setCurrent(upward ? found.length - 1 : 0)
    }
    if (needle.length < MIN_SEARCH) return search()
    const timer = setTimeout(search, SEARCH_DEBOUNCE)
    return () => clearTimeout(timer)
  }, [text, ...deps])

  useEffect(() => {
    const match = ranges[current]
    CSS.highlights.set('search', new Highlight(...ranges))
    CSS.highlights.set('search-current', match ? new Highlight(match) : new Highlight())
    let box = match?.startContainer.parentElement
    for (let details = box?.closest('details'); details; details = details.parentElement?.closest('details'))
      details.open = true
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY)))
      box = box.parentElement
    if (box) box.scrollTop += match.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 2
  }, [ranges, current])

  useEffect(
    () => () => {
      CSS.highlights.delete('search')
      CSS.highlights.delete('search-current')
    },
    [],
  )

  const step = (by: number) => ranges.length && setCurrent((current + by + ranges.length) % ranges.length)
  return (
    <div className="find-bar">
      <SearchInput
        autoFocus
        value={text}
        placeholder={label}
        aria-label={label}
        style={{ flex: 1 }}
        onChange={e => setText(e.target.value)}
        onClear={() => setText('')}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault()
            step(e.shiftKey === !!upward ? 1 : -1)
          } else if (e.key === 'Escape') {
            e.stopPropagation()
            onClose()
          }
        }}
      />
      <span className="sub">
        {text.trim().length >= MIN_SEARCH &&
          (ranges.length ? `${upward ? ranges.length - current : current + 1}/${ranges.length}` : 'No matches')}
      </span>
      <button
        className="ghost icon small"
        title={`Previous match (${upward ? 'Enter' : 'Shift+Enter'})`}
        aria-label="Previous match"
        onClick={() => step(-1)}
      >
        <Icon name="chevron-up" size={14} />
      </button>
      <button
        className="ghost icon small"
        title={`Next match (${upward ? 'Shift+Enter' : 'Enter'})`}
        aria-label="Next match"
        onClick={() => step(1)}
      >
        <Icon name="chevron-down" size={14} />
      </button>
      <button className="ghost icon small" title="Close (Esc)" aria-label="Close search" onClick={onClose}>
        ✕
      </button>
    </div>
  )
}
