import { useEffect, useState } from 'react'
import { run, useQuery } from 'switchboard'
import { Icon } from 'base/lib/icons'
import { refId, refType } from 'base/lib/links'
import { newChat, type ChatContext } from 'chat/lib/chats'

/**
 * Opens a new chat about a PR, in its folder. While the PR is open and has a local checkout, `github.checkout` moves the
 * chat's folder to a checkout of its branch before the first message is sent. The PR heads the chat's context, with
 * `links` (such as its project) under it; a `scope` opens that scoped new chat instead of the unscoped one.
 */
export async function newPrChat(
  pr: {
    url: string
    repo: string
    number: number
    title: string | null
    folder: string | null
    branch: string | null
    is_open: number
  },
  client: string,
  { links = [], scope = '' }: { links?: ChatContext[]; scope?: string } = {},
) {
  const { url, repo, number, title, folder, branch, is_open } = pr
  const label = `${repo}#${number}`
  await newChat(client, {
    scope,
    cwd: folder ?? '',
    links: [{ ref: `pr:${url}`, label, text: `- PR ${label}${title ? ` "${title}"` : ''}: ${url}`, links }],
    ...(folder &&
      branch &&
      is_open && {
        cwdRun: () =>
          run('github.checkout', { repo, number, branch, draft: scope ? `NewChat.${scope}.cwd` : 'NewChat.cwd' }),
      }),
  })
}

const MERGEABLE = ['CLEAN', 'UNSTABLE', 'HAS_HOOKS']
/** Approved, neither auto-merging nor queued, and GitHub would squash it now. */
export const canSquash = (pr: { status: string; auto_merge: number; queued: number; merge_state: string | null }) =>
  pr.status === 'ready' && !pr.auto_merge && !pr.queued && MERGEABLE.includes(pr.merge_state ?? '')

export function MergeButton({ url, onError }: { url: string; onError: (error: string) => void }) {
  const [runId, setRunId] = useState('')
  return runId ? (
    <Merging runId={runId} onError={onError} onDone={() => setRunId('')} />
  ) : (
    <button
      className="icon ghost"
      title="Squash and merge"
      aria-label="Squash and merge"
      onClick={() =>
        run('github.merge', { url })
          .then(setRunId)
          .catch((e: Error) => onError(e.message))
      }
    >
      <Icon name="git-merge" />
    </button>
  )
}

function Merging({ runId, onError, onDone }: { runId: string; onError: (error: string) => void; onDone: () => void }) {
  const mergeRun = useQuery<{ state: string; summary: string | null }>('core_runs', { id: runId })?.[0]
  const finished = !!mergeRun && !['queued', 'running'].includes(mergeRun.state)
  useEffect(() => {
    if (!finished) return
    if (mergeRun.state !== 'success') onError(mergeRun.summary || 'Merge failed')
    onDone()
  }, [finished])
  return (
    <button className="icon ghost" title="Merging" aria-label="Merging" disabled>
      <span className="spinner" style={{ margin: 0 }} />
    </button>
  )
}

/** The tone of each PR status, the same on every card. `github_ref_details` keeps merged and closed `muted` so pickers skip them. */
export const PR_TONES: Record<string, string> = {
  commented: 'info',
  needs_action: 'warn',
  ready: 'good',
  awaiting_review: 'agents',
  opened: 'accent',
  draft: 'muted',
  merged: 'good',
  closed: 'bad',
}

const DAY = 86_400_000

/**
 * How long a PR has waited for review since it was first posted, ticking every minute. Given its `posts` (JSON), it counts
 * from the first post whose ref id is a URL instead, labelled with its ref type and linking to it.
 */
export function Waiting({ since, posts }: { since: number; posts?: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  const post = posts
    ? (JSON.parse(posts) as { ref: string; label: string | null; posted_at: number }[]).find(p =>
        /^https?:/.test(refId(p.ref)),
      )
    : undefined
  const ms = now - (post?.posted_at ?? since)
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  const age =
    minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(ms / DAY)}d`
  const color = ms >= 7 * DAY ? 'var(--bad)' : ms >= 3 * DAY ? 'var(--warn)' : undefined
  const type = post && refType(post.ref)
  return (
    <span
      className="waiting"
      title={`Posted for review ${new Date(post?.posted_at ?? since).toLocaleString()}`}
      style={{ color }}
    >
      {post && type ? (
        <a href={refId(post.ref)} target="_blank" rel="noreferrer">
          {post.label ?? type[0].toUpperCase() + type.slice(1)}: {age}
        </a>
      ) : (
        age
      )}
    </span>
  )
}
