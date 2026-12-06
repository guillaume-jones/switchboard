import { useEffect, useState, type CSSProperties } from 'react'
import { Ref, useQuery, type CardProps } from 'switchboard'
import { Icon, type IconName } from 'base/lib/icons'
import { Disclosure } from 'base/lib/disclosure'
import { matches, useSearch } from 'base/lib/scan'
import { useMobile } from 'base/lib/theme'
import { canSquash, MergeButton, newPrChat } from './lib/prs'

type Pr = {
  id: string
  url: string
  repo: string
  number: number
  title: string | null
  ci: string | null
  ci_failing: number
  merge_state: string | null
  auto_merge: number
  queued: number
  new_comments: number | null
  folder: string | null
  branch: string | null
  status: string
  is_open: number
  posted_at: number | null
  posts: string
}

const GROUPS: [string, string, string][] = [
  ['commented', 'Commented', 'var(--info)'],
  ['needs_action', 'Needs action', 'var(--warn)'],
  ['ready', 'Ready', 'var(--good)'],
  ['awaiting_review', 'Awaiting review', 'var(--accent)'],
  ['draft', 'Drafts', 'var(--muted)'],
  ['merged', 'Merged', 'var(--good)'],
]
const CI: Record<string, [IconName, string, string]> = {
  SUCCESS: ['check', 'CI passed', 'var(--good)'],
  FAILURE: ['x', 'CI failed', 'var(--bad)'],
  ERROR: ['x', 'CI error', 'var(--bad)'],
}
const IGNORED_FAILED: [IconName, string, string] = [
  'alert',
  'Only non-required or ignored checks failed',
  'var(--warn)',
]
const CONFLICTS: [IconName, string, string] = ['alert-fill', 'Merge conflicts', 'var(--bad)']
const BEHIND: [IconName, string, string] = [
  'git-compare',
  'Behind base branch: must be updated before merging',
  'var(--warn)',
]
const AUTO_MERGE: [IconName, string, string] = ['git-merge', 'Auto-merge enabled', 'var(--good)']
const QUEUED: [IconName, string, string] = ['git-merge', 'In the merge queue', 'var(--warn)']
const DAY = 86_400_000
const LINK: CSSProperties = { cursor: 'pointer', color: 'inherit', textDecoration: 'none' }

/**
 * PRs you opened, grouped like GitHub's inbox, plus those merged in the past 14 days, but for those of a project. With
 * `project`, all of that project's PRs instead. PRs closed without merging are left out.
 */
export default function PRs({ project, slot }: CardProps<{ project?: number }>) {
  const [search] = useSearch('PRs', slot)
  const prs = (
    useQuery<Pr & { project?: number | null }>(
      project ? 'github.project_pr_list' : 'github_items',
      project ? { project } : {},
    ) ?? []
  ).filter(
    pr =>
      pr.status !== 'closed' &&
      (project || !pr.project) &&
      matches(search, pr.title, `${pr.repo}#${pr.number}`, pr.branch),
  )
  const [showDone, setShowDone] = useState(false)
  const [error, setError] = useState<string>()
  const client = useMobile() ? 'mobile' : 'desktop'
  const open = prs.filter(pr => pr.is_open)
  const waiting = open.some(pr => pr.status === 'awaiting_review' && pr.posted_at)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!waiting) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [waiting])
  const done = prs.filter(pr => !pr.is_open)

  const startChat = (pr: Pr) => newPrChat(pr, client).catch((e: Error) => setError(e.message))

  const icon = ([name, label, color]: [IconName, string, string]) => (
    <span key={label} title={label} aria-label={label} style={{ color, display: 'inline-flex' }}>
      <Icon name={name} />
    </span>
  )

  const row = (pr: Pr) => (
    <div key={pr.id} className="list-row trailing" style={{ opacity: pr.is_open ? 1 : 0.7 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <a
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          title={pr.url}
          className="ellipsis"
          style={{ ...LINK, display: 'block' }}
        >
          {pr.title ?? pr.url}
        </a>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            columnGap: 10,
            rowGap: 2,
            marginTop: 4,
            color: 'var(--muted)',
            fontSize: 12,
          }}
        >
          <span>
            {pr.repo.split('/').pop()}#{pr.number}
          </span>
          {(JSON.parse(pr.posts) as { ref: string; label: string | null }[]).map(post => (
            <Ref key={post.ref} ref={post.ref} label={post.label} title={null} context="chip" />
          ))}
          {!!pr.is_open && (
            <>
              {pr.status === 'awaiting_review' && pr.posted_at && <Waiting ms={now - pr.posted_at} />}
              {pr.ci === 'PENDING' && <span className="spinner ci" title="CI running" aria-label="CI running" />}
              {pr.ci === 'EXPECTED' && (
                <span className="spinner ci waiting" title="CI waiting" aria-label="CI waiting" />
              )}
              {pr.ci &&
                CI[pr.ci] &&
                icon(
                  pr.ci !== 'SUCCESS' && (!pr.ci_failing || pr.merge_state === 'UNSTABLE') ? IGNORED_FAILED : CI[pr.ci],
                )}
              {pr.merge_state === 'DIRTY' && icon(CONFLICTS)}
              {pr.merge_state === 'BEHIND' && icon(BEHIND)}
              {!!pr.auto_merge && icon(AUTO_MERGE)}
              {!!pr.queued && icon(QUEUED)}
              {!!pr.new_comments && (
                <span style={{ color: 'var(--warn)' }}>
                  {pr.new_comments} new comment{pr.new_comments > 1 ? 's' : ''}
                </span>
              )}
            </>
          )}
        </div>
      </div>
      <div style={{ display: 'flex' }}>
        {canSquash(pr) && <MergeButton url={pr.url} onError={setError} />}
        <button className="icon ghost" title="New chat about this PR" onClick={() => startChat(pr)}>
          <Icon name="comment-ai" />
        </button>
      </div>
    </div>
  )

  const groups = (rows: Pr[]) =>
    GROUPS.map(([status, label, color]) => {
      const matching = rows.filter(pr => pr.status === status)
      return (
        matching.length > 0 && (
          <div key={status}>
            <div className="group-heading" style={{ '--tone': color } as CSSProperties}>
              {label} <span className="count">{matching.length}</span>
            </div>
            {matching.map(row)}
          </div>
        )
      )
    })

  return (
    <div>
      {error && <div className="error-line">{error}</div>}
      {open.length === 0 && <div className="empty idle">{search.trim() ? 'No matching open PRs' : 'No open PRs'}</div>}
      {groups(open)}
      {done.length > 0 && (
        <Disclosure
          label="Done"
          count={done.length}
          open={showDone || !!search.trim()}
          onToggle={() => setShowDone(!showDone)}
        >
          {groups(done)}
        </Disclosure>
      )}
    </div>
  )
}

function Waiting({ ms }: { ms: number }) {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  const label =
    minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(ms / DAY)}d`
  const color = ms >= 7 * DAY ? 'var(--bad)' : ms >= 3 * DAY ? 'var(--warn)' : undefined
  return (
    <span title={`Posted for review ${new Date(Date.now() - ms).toLocaleString()}`} style={{ color }}>
      {label}
    </span>
  )
}
