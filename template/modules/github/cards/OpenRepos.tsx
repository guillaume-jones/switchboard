import { run, type CardProps } from 'switchboard'
import { Icon } from 'base/lib/icons'
import { useMobile } from 'base/lib/theme'

/** Opens a project's folder and its latest PRs in Zed, on the desktop. */
export default function OpenRepos({ project }: CardProps<{ project: number }>) {
  if (useMobile()) return null
  return (
    <button
      className="ghost icon"
      title="Open the project folder and latest PRs in Zed (primary checkouts)"
      aria-label="Open in Zed"
      onClick={() => run('github.open-repos', { project }).catch(console.error)}
    >
      <Icon name="code-square" />
    </button>
  )
}
