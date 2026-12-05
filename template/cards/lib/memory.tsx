import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'

const remembered = new Map<string, unknown>()

/** `useState` that outlives unmounting, under `key`, until the card reloads: what is open when you come back to a page. */
export function useRemembered<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => (remembered.has(key) ? (remembered.get(key) as T) : initial))
  const set = (next: T) => {
    remembered.set(key, next)
    setValue(next)
  }
  return [value, set] as const
}

const RESTORE_FOR = 3000

/**
 * Keeps `ref`'s scroll offset under `key` while it is unmounted, and scrolls back there once its content has grown tall
 * enough again, unless you scroll first. Pass `ready` false while the element is not rendered yet.
 */
export function useScrollMemory(ref: RefObject<HTMLElement | null>, key: string, ready = true) {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const target = (remembered.get(`scroll:${key}`) as number | undefined) ?? 0
    let restoring = true
    const restore = () => {
      if (!restoring) return
      el.scrollTop = target
      if (Math.abs(el.scrollTop - target) < 1) restoring = false
    }
    const stop = () => {
      restoring = false
    }
    const save = () => {
      if (!restoring) remembered.set(`scroll:${key}`, el.scrollTop)
    }
    const grown = new ResizeObserver(restore)
    for (const child of el.children) grown.observe(child)
    const timer = setTimeout(stop, RESTORE_FOR)
    const input = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
    input.forEach(type => el.addEventListener(type, stop, { passive: true }))
    el.addEventListener('scroll', save, { passive: true })
    restore()
    return () => {
      grown.disconnect()
      clearTimeout(timer)
      input.forEach(type => el.removeEventListener(type, stop))
      el.removeEventListener('scroll', save)
    }
  }, [key, ready])
}

/** A scrolling `div` that comes back at the offset it was left at under `memory`. */
export function ScrollBox({ memory, style, children }: { memory: string; style?: CSSProperties; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useScrollMemory(box, memory)
  return (
    <div ref={box} style={style}>
      {children}
    </div>
  )
}
