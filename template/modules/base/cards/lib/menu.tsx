import { useMobile } from './theme'

type MenuItem = { label: string; onClick: () => void; shortcut?: string; danger?: boolean }
/** `-` is a separator, dropped at either end or next to another; falsy entries are skipped. */
export type MenuEntry = MenuItem | '-' | false | '' | null | undefined

/** A menu at a point of the window, moved to fit inside it. */
export function ContextMenu({
  x,
  y,
  entries,
  onClose,
}: {
  x: number
  y: number
  entries: MenuEntry[]
  onClose: () => void
}) {
  const mobile = useMobile()
  const shown = entries
    .filter((entry): entry is MenuItem | '-' => !!entry)
    .filter((entry, at, all) => entry !== '-' || (at > 0 && at < all.length - 1 && all[at - 1] !== '-'))
  return (
    <>
      <div
        className="context-menu-backdrop"
        onClick={onClose}
        onContextMenu={e => {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }}
      />
      <div
        className="folder-list menu context-menu"
        role="menu"
        style={{ left: x, top: y }}
        ref={element => {
          if (!element) return
          const box = element.getBoundingClientRect()
          if (box.right > window.innerWidth - 4)
            element.style.left = `${Math.max(4, window.innerWidth - box.width - 4)}px`
          if (box.bottom > window.innerHeight - 4)
            element.style.top = `${Math.max(4, window.innerHeight - box.height - 4)}px`
          if (!element.contains(document.activeElement))
            element.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
        }}
        onKeyDown={e => {
          e.stopPropagation()
          if (e.key === 'Escape') onClose()
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          const buttons = [...e.currentTarget.querySelectorAll('button')]
          const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
          buttons[(at + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length].focus()
        }}
        onClick={e => {
          e.stopPropagation()
          onClose()
        }}
        onContextMenu={e => {
          e.preventDefault()
          e.stopPropagation()
        }}
      >
        {shown.map((entry, at) =>
          entry === '-' ? (
            <hr key={at} />
          ) : (
            <button key={at} role="menuitem" data-danger={entry.danger ? '' : undefined} onClick={entry.onClick}>
              {entry.label}
              {!mobile && entry.shortcut && <kbd>{entry.shortcut}</kbd>}
            </button>
          ),
        )}
      </div>
    </>
  )
}
