import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react'
import { Icon, type IconName } from './icons'
import { useMobile } from './theme'

/** `menu` actions only show in the long-press menu on phones. */
export type BlockAction = {
  icon: IconName
  label: string
  run: () => void
  active?: boolean
  tone?: string
  menu?: boolean
}
type Shown = { lines: string; style: CSSProperties; menu?: boolean }

const LONG_PRESS = 450
const DOUBLE_TAP = 300
const SLOP = 10
const HIDE_DELAY = 150

/** Stops iOS selecting text around a held block, which `user-select` on the block alone does not. */
const holding = (on: boolean) => document.documentElement.toggleAttribute('data-holding-block', on)

const blockAt = (target: EventTarget | null, root: Element) => {
  const block = (target as Element | null)?.closest?.<HTMLElement>('[data-block]')
  return block && root.contains(block) ? block : undefined
}

/**
 * Actions on the Markdown blocks (`data-block`, see `renderMarkdown`) of the element given `handlers`: a bar of icons
 * over the right end of the hovered block's first line, left of its own `.block-mark` if it has one; on phones, a menu on a long press (which turns off selecting
 * text there) and `onDoubleTap` on a double tap. Render `overlay` beside that element.
 */
export function useBlockActions(actionsFor: (lines: string) => BlockAction[], onDoubleTap?: (lines: string) => void) {
  const mobile = useMobile()
  const [shown, setShown] = useState<Shown>()
  const root = useRef<HTMLElement>(null)
  const hovered = useRef<HTMLElement>(undefined)
  const bar = useRef<HTMLDivElement>(null)
  const press = useRef<{ timer?: number; x: number; y: number; long?: boolean; tap?: { lines: string; at: number } }>({
    x: 0,
    y: 0,
  })
  const hiding = useRef<number>(undefined)
  const release = () => {
    clearTimeout(press.current.timer)
    holding(false)
  }
  useEffect(() => () => clearTimeout(hiding.current), [])
  const hovering = !!shown && !shown.menu
  useEffect(() => {
    if (!hovering) return
    const hide = () => setShown(undefined)
    window.addEventListener('scroll', hide, true)
    return () => window.removeEventListener('scroll', hide, true)
  }, [hovering])
  useEffect(() => {
    const marked = shown
      ? [...(root.current?.querySelectorAll<HTMLElement>(`[data-block="${shown.lines}"]`) ?? [])]
      : []
    marked.forEach(block => block.setAttribute('data-hovered', ''))
    return () => marked.forEach(block => block.removeAttribute('data-hovered'))
  }, [shown?.lines])
  const leave = (e: MouseEvent) => {
    const to = e.relatedTarget as Node | null
    if (to instanceof Node && (root.current?.contains(to) || bar.current?.contains(to))) return
    clearTimeout(hiding.current)
    hiding.current = window.setTimeout(() => setShown(undefined), HIDE_DELAY)
  }
  const handlers = {
    'data-blocks': '',
    onMouseMove(e: MouseEvent<HTMLElement>) {
      if (mobile) return
      const block = blockAt(e.target, e.currentTarget)
      if (!block) return
      clearTimeout(hiding.current)
      if (block === hovered.current && hovering) return
      root.current = e.currentTarget
      hovered.current = block
      const line = block.getClientRects()[0] ?? block.getBoundingClientRect()
      const mark = [...block.querySelectorAll('.block-mark')].find(m => m.closest('[data-block]') === block)
      const right = mark ? mark.getBoundingClientRect().left - 2 : e.currentTarget.getBoundingClientRect().right
      setShown({
        lines: block.dataset.block!,
        style: { top: line.top + Math.min(line.height, 24) / 2, right: window.innerWidth - right },
      })
    },
    onMouseLeave: leave,
    onPointerDown(e: PointerEvent<HTMLElement>) {
      clearTimeout(press.current.timer)
      press.current.long = false
      const block = e.pointerType === 'touch' && blockAt(e.target, e.currentTarget)
      if (!block) return
      root.current = e.currentTarget
      Object.assign(press.current, { x: e.clientX, y: e.clientY })
      holding(true)
      press.current.timer = window.setTimeout(() => {
        press.current.long = true
        getSelection()?.removeAllRanges()
        const { top, bottom } = block.getBoundingClientRect()
        const below = bottom + 4 < window.innerHeight * 0.6
        setShown({
          lines: block.dataset.block!,
          menu: true,
          style: below
            ? { top: Math.max(bottom, 0) + 4, left: 12 }
            : { bottom: window.innerHeight - Math.max(top, 60) + 4, top: 'auto', left: 12 },
        })
      }, LONG_PRESS)
    },
    onPointerMove(e: PointerEvent) {
      if (Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > SLOP) release()
    },
    onPointerUp: release,
    onPointerCancel: release,
    onContextMenu(e: MouseEvent<HTMLElement>) {
      if (mobile && blockAt(e.target, e.currentTarget)) e.preventDefault()
    },
    onClickCapture(e: MouseEvent<HTMLElement>) {
      if (press.current.long) {
        press.current.long = false
        e.preventDefault()
        e.stopPropagation()
        return
      }
      const block = mobile && onDoubleTap && blockAt(e.target, e.currentTarget)
      if (!block || (e.target as Element).closest('a, button')) return
      const lines = block.dataset.block!
      const { tap } = press.current
      press.current.tap =
        tap?.lines === lines && e.timeStamp - tap.at < DOUBLE_TAP ? undefined : { lines, at: e.timeStamp }
      if (!press.current.tap) onDoubleTap(lines)
    },
  }
  const actions = shown ? actionsFor(shown.lines).filter(a => shown.menu || !a.menu) : []
  const overlay =
    !shown || !actions.length ? null : shown.menu ? (
      <>
        <div className="block-menu-backdrop" onClick={() => setShown(undefined)} />
        <div
          className="folder-list menu block-menu"
          data-up={shown.style.bottom === undefined ? undefined : ''}
          role="menu"
          style={{ position: 'fixed', ...shown.style }}
          onClickCapture={() => setShown(undefined)}
        >
          {actions.map(action => (
            <button key={action.label} type="button" role="menuitem" onClick={action.run}>
              <Icon name={action.icon} /> {action.label}
            </button>
          ))}
        </div>
      </>
    ) : (
      <div
        ref={bar}
        className="block-actions"
        style={shown.style}
        onMouseEnter={() => clearTimeout(hiding.current)}
        onMouseLeave={leave}
      >
        {actions.map(action => (
          <button
            key={action.label}
            type="button"
            className="ghost icon small"
            title={action.label}
            aria-label={action.label}
            aria-pressed={action.active}
            data-tone={action.tone}
            onClick={() => {
              action.run()
              setShown(undefined)
            }}
          >
            <Icon name={action.icon} />
          </button>
        ))}
      </div>
    )
  return { handlers, overlay }
}
