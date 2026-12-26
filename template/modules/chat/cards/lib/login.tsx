import { useEffect, useState } from 'react'
import { run, useQuery } from 'switchboard'
import { Icon } from 'base/lib/icons'

/** Warns above a message box that Claude Code is logged out, with a button that opens the login page on the Mac. */
export function LoginWarning() {
  const loggedOut = useQuery<{ logged_in: number }>('claude_login')?.[0]?.logged_in === 0
  const [runId, setRunId] = useState('')
  const [error, setError] = useState('')
  const login = useQuery<{ state: string; summary: string | null }>('core_runs', { id: runId })?.[0]
  const waiting = !!runId && (!login || login.state === 'running')

  useEffect(() => {
    run('claude.auth').catch(console.error)
  }, [])

  if (!loggedOut) return null
  const failure = error || (login?.state === 'failure' && (login.summary ?? 'Claude login failed'))
  return (
    <div className="login-warning" role="alert">
      <Icon name="alert" />
      <span>
        {waiting ? 'Finish logging in to Claude in the browser on your Mac.' : 'Claude is not logged in.'}
        {failure && ` ${failure}.`}
      </span>
      <button
        type="button"
        onClick={() => {
          setError('')
          run('claude.login').then(setRunId, (e: Error) => setError(e.message))
        }}
      >
        {waiting ? 'Open again' : 'Log in'}
      </button>
    </div>
  )
}
