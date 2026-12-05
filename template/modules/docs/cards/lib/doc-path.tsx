import { useEffect } from 'react'
import { pty, run } from 'switchboard'
import { relativePath } from 'base/lib/markdown'
import { useMobile } from 'base/lib/theme'

/** Keeps `docs_files` current for `path` with a `docs.watch` run, attached while mounted and reused across remounts through `localStorage`. */
export function useDocWatch(path: string) {
  useEffect(() => {
    if (!path) return
    const key = `Doc.watch:${path}`
    let connection: ReturnType<typeof pty> | undefined
    let disposed = false
    const connect = async (retry: boolean) => {
      const stored = localStorage.getItem(key)
      const id = stored ?? (await run('docs.watch', { path }))
      localStorage.setItem(key, id)
      if (disposed) return
      connection = pty(id, {
        data: () => undefined,
        close: () => {
          connection = undefined
          if (disposed) return
          localStorage.removeItem(key)
          if (retry) connect(false).catch(console.error)
        },
      })
    }
    connect(true).catch(console.error)
    return () => {
      disposed = true
      connection?.close()
    }
  }, [path])
}

/** A previewed file's path, as `./…` inside `cwd`: opens it in its default app, or its folder on ⇧-click. Not on phones. */
export function DocPath({ path, cwd }: { path: string; cwd?: string | null }) {
  const mobile = useMobile()
  if (mobile) return null
  return (
    <div className="doc-path ellipsis" title={path}>
      <a
        href="#"
        title="Open in its default app (⇧-click for its folder)"
        onMouseDown={e => e.shiftKey && e.preventDefault()}
        onClick={e => {
          e.preventDefault()
          const target = e.shiftKey ? path.slice(0, path.lastIndexOf('/')) || '/' : path
          run('ui.reveal', { path: target }).catch(console.error)
        }}
      >
        {relativePath(path, cwd)}
      </a>
    </div>
  )
}
