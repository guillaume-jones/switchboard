import { type CardProps } from 'switchboard'
import { ScanHeader, useSearch } from 'base/lib/scan'

export default function PRsHeader({ slot }: CardProps) {
  return <ScanHeader view="github_scan_status" command="github.scan" search={useSearch('PRs', slot)} />
}
