import { run, useQuery } from 'switchboard'
import { Icon } from './icons'
import { useDraft } from './drafts'
import { SearchInput } from './search'

/** The search typed in a card's tile bar, shared by the card and its header. */
export const useSearch = (card: string, slot?: string) =>
  useDraft(`${card}.search:${slot?.replace(/\/header$/, '') ?? ''}`)

export const matches = (search: string, ...fields: (string | number | null)[]) =>
  fields.join(' ').toLowerCase().includes(search.trim().toLowerCase())

type ScanStatus = { running: number; last_scan: string | null; last_state: string | null; last_summary: string | null }

/** An optional search field, the last successful run of `command` from `view`, and a button to run it now, for a tile bar. */
export function ScanHeader({
  view,
  command,
  search,
}: {
  view: string
  command: string
  search?: ReturnType<typeof useSearch>
}) {
  const status = useQuery<ScanStatus>(view)?.[0]
  const failed = status?.last_state === 'failure'
  const lastScan = status?.last_scan
  const time =
    lastScan &&
    (lastScan.slice(0, 10) === new Date().toLocaleDateString('sv') ? lastScan.slice(11, 16) : lastScan.slice(5, 16))

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      {search && (
        <SearchInput
          type="search"
          placeholder="Search"
          aria-label="Search"
          value={search[0]}
          onChange={e => search[1](e.target.value)}
          onClear={() => search[1]('')}
          style={{ width: 160, minWidth: 0, flexShrink: 1 }}
        />
      )}
      <span
        style={{ display: 'flex', alignItems: 'center', gap: 4, color: failed ? 'var(--bad)' : 'var(--muted)' }}
        title={(failed && (status.last_summary || 'Latest scan failed')) || (time ? 'Last scan' : 'Never scanned')}
      >
        <Icon name="clock" />
        {time || '—'}
      </span>
      <button
        className="ghost icon"
        title={status?.running ? 'Scanning' : 'Scan now'}
        aria-label={status?.running ? 'Scanning' : 'Scan now'}
        disabled={!!status?.running}
        onClick={() => run(command, {})}
      >
        {status?.running ? <span className="spinner" style={{ margin: 0 }} /> : <Icon name="sync" />}
      </button>
    </div>
  )
}
