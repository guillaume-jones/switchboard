import { run, type CardProps } from 'switchboard'
import { Icon } from 'base/lib/icons'
import { ScanHeader } from 'base/lib/scan'
import { useMobile } from 'base/lib/theme'

export default function PRsHeader({ project }: CardProps<{ project?: number }>) {
  const desktop = !useMobile()
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      {project && desktop && (
        <button
          className="ghost icon"
          title="Open the project folder and latest PRs in Zed (primary checkouts)"
          aria-label="Open in Zed"
          onClick={() => run('github.open-repos', { project }).catch(console.error)}
        >
          <Icon name="code-square" />
        </button>
      )}
      <ScanHeader view="github_scan_status" command="github.scan" />
    </div>
  )
}
