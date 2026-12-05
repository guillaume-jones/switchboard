import { run, useQuery } from 'switchboard'
import { Icon } from './icons'

type ScanStatus = { running: number; last_scan: string | null; last_state: string | null; last_summary: string | null }

/** Last successful run of `command` from `view`, and a button to run it now, for a tile bar. */
export function ScanHeader({ view, command }: { view: string; command: string }) {
  const status = useQuery<ScanStatus>(view)?.[0]
  const failed = status?.last_state === 'failure'
  const lastScan = status?.last_scan
  const time =
    lastScan &&
    (lastScan.slice(0, 10) === new Date().toLocaleDateString('sv') ? lastScan.slice(11, 16) : lastScan.slice(5, 16))

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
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
