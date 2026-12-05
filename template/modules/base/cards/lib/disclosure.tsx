import { useState, type ReactNode } from 'react'
import { Icon } from './icons'

export function Disclosure({
  label,
  count,
  open,
  onToggle,
  children,
}: {
  label: string
  count: number
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  const [mounted, setMounted] = useState(open)
  if (open && !mounted) setMounted(true)
  return (
    <>
      <button className="ghost disclosure" aria-expanded={open} onClick={onToggle}>
        <Icon name="chevron-right" />
        {label} <span className="count">{count}</span>
      </button>
      <div
        className="collapse"
        data-open={open ? '' : undefined}
        onTransitionEnd={e => e.target === e.currentTarget && !open && setMounted(false)}
      >
        <div>{mounted && children}</div>
      </div>
    </>
  )
}

const running = new WeakMap<HTMLDetailsElement, Animation[]>()

/**
 * A capturing click listener that animates `<details>` opening and closing: its children grow from or shrink to nothing
 * in 100 ms, up to 500 ms for a screen's height or more. Clicking again mid-way reverses it.
 */
export function animateDetails(event: MouseEvent) {
  const summary = event.target instanceof Element ? event.target.closest('summary') : null
  const details = summary?.parentElement
  if (!(details instanceof HTMLDetailsElement) || details.querySelector(':scope > summary') !== summary) return
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const children = [...details.children].filter((c): c is HTMLElement => c !== summary && c instanceof HTMLElement)
  if (!children.length) return
  event.preventDefault()
  const current = running.get(details)
  if (current) {
    details.toggleAttribute('data-closing')
    return current.forEach(a => a.reverse())
  }
  const closing = details.open
  details.toggleAttribute('data-closing', closing)
  details.open = true
  const height = children.reduce((sum, c) => sum + c.offsetHeight, 0)
  const animations = children.map(c => {
    const frames = [{ height: '0px' }, { height: `${c.offsetHeight}px` }]
    return c.animate(closing ? frames.reverse() : frames, {
      duration: 100 + 400 * Math.min(1, height / window.innerHeight),
      easing: 'cubic-bezier(.65, 0, .35, 1)',
    })
  })
  running.set(details, animations)
  Promise.all(animations.map(a => a.finished)).then(
    () => {
      running.delete(details)
      details.removeAttribute('data-closing')
      details.open = closing === animations[0].playbackRate < 0
    },
    () => running.delete(details),
  )
}
