import { OCTICONS } from './octicons'

const THUMB_FILL =
  '<path d="M0 7.25C0 6.56.56 6 1.25 6h1.5C3.44 6 4 6.56 4 7.25v7.5C4 15.44 3.44 16 2.75 16h-1.5C.56 16 0 15.44 0 14.75ZM5 16V6.6L8.347.631A.75.75 0 0 1 9.123.26l.238.04a3.25 3.25 0 0 1 2.591 4.098L11.494 6h.665a3.25 3.25 0 0 1 3.118 4.167l-1.135 3.859A2.751 2.751 0 0 1 11.503 16Z"/>'

export const ICONS = {
  ...OCTICONS,
  briefcase:
    '<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M2.5 3.75h11a1.75 1.75 0 0 1 1.75 1.75v6a1.75 1.75 0 0 1-1.75 1.75h-11a1.75 1.75 0 0 1-1.75-1.75v-6a1.75 1.75 0 0 1 1.75-1.75ZM5.25 3.5V2.25a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1V3.5"/>',
  'briefcase-plus':
    '<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M7.5 13.25h-5a1.75 1.75 0 0 1-1.75-1.75v-6a1.75 1.75 0 0 1 1.75-1.75h11a1.75 1.75 0 0 1 1.75 1.75v2M5.25 3.5V2.25a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1V3.5M12.25 9.75v5M9.75 12.25h5"/>',
  'thumbsup-fill': THUMB_FILL,
  'thumbsdown-fill': `<g transform="rotate(180 8 8)">${THUMB_FILL}</g>`,
}
export type IconName = keyof typeof ICONS

export const Icon = ({ name, size = 12 }: { name: IconName; size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden
    style={{ flexShrink: 0, verticalAlign: '-0.125em' }}
    dangerouslySetInnerHTML={{ __html: ICONS[name] }}
  />
)

export function ArchiveIcon({ unarchive }: { unarchive: boolean }) {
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
      <rect x="1.5" y="2.5" width="13" height="3" rx="0.5" />
      <path d="M2.5 5.5v7a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-7" />
      <path d={unarchive ? 'M8 12V8M6 10l2-2 2 2' : 'M6.5 8.5h3'} />
    </svg>
  )
}

export function TerminalIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <path d="M4.5 6l2 2-2 2M8.5 10.5h3" />
    </svg>
  )
}

export function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 0.15s' }}
    >
      <path d="M6 3l5 5-5 5" />
    </svg>
  )
}
