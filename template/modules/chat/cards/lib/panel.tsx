import { useEffect, useMemo, useRef, useState } from 'react'
import { mutate, run } from 'switchboard'

const VARS = ['bg', 'panel', 'raised', 'fg', 'muted', 'border', 'accent', 'info', 'good', 'warn', 'bad', 'radius']

/**
 * Goes before the agent's page: blocks the network, sets the theme, calls the page's `render(data)` with each
 * version of its data, shows its errors in it, and reports them, its height and, on the desktop, clicked links.
 */
const head = () => {
  const theme = getComputedStyle(document.documentElement)
  const mobile = document.documentElement.hasAttribute('data-mobile')
  return `<!doctype html><meta charset="utf-8"><base target="_blank">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">
<style>
:root { color-scheme: dark; ${VARS.map(name => `--${name}: ${theme.getPropertyValue(`--${name}`)};`).join(' ')}
  font: 13px/1.45 ${theme.fontFamily}; color: var(--fg); scrollbar-color: #ffffff40 transparent }
body { margin: 0; padding: 8px 10px; overflow-wrap: anywhere }
a { color: var(--info) }
h1, h2, h3, p { margin: 0 0 4px; font-size: inherit }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums }
th, td { padding: 1px 8px 1px 0; text-align: left }
th { color: var(--muted); font-weight: 500 }
progress { appearance: none; width: 100%; height: 6px; border: 0 }
::-webkit-progress-bar { background: var(--raised); border-radius: 3px }
::-webkit-progress-value { background: var(--accent); border-radius: 3px }
button, input, select { font: inherit }
</style>
<script>
{
  const report = message => parent.postMessage(message, '*')
  report({ error: '' })
  const fail = message => {
    report({ error: message })
    let box = document.getElementById('panel-error')
    if (!box) {
      box = document.createElement('div')
      box.id = 'panel-error'
      box.style.color = 'var(--bad)'
      document.documentElement.append(box)
    }
    box.textContent = message
  }
  addEventListener('error', e => fail(e.message))
  addEventListener('unhandledrejection', e => fail(String(e.reason)))
  addEventListener('message', e => {
    const json = e.source === parent && e.data?.json
    if (!json) return
    document.getElementById('panel-error')?.remove()
    report({ error: '' })
    try {
      window.render?.(JSON.parse(json))
    } catch (error) {
      fail(error + ', with the data ' + json.slice(0, 80))
    }
  })
  ${
    mobile
      ? ''
      : `addEventListener('click', e => {
    const link = e.target.closest?.('a[href]')
    if (!link || !/^(https?|mailto):/i.test(link.href)) return
    e.preventDefault()
    report({ url: link.href })
  })`
  }
  new ResizeObserver(() => report({ height: document.documentElement.offsetHeight })).observe(document.documentElement)
}
</script>
`
}

/** The page a chat's agent keeps under the header (sessions.panel), sandboxed since any script in the app can start commands. */
export function Panel({ session, html, data, error }: { session: string; html: string; data: string; error: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const reported = useRef(error)
  const [height, setHeight] = useState(0)
  const page = useMemo(() => head() + html, [html])
  const send = () => frame.current?.contentWindow?.postMessage({ json: data }, '*')
  useEffect(send, [data])
  useEffect(() => {
    const receive = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return
      const { height, url, error } = e.data ?? {}
      if (typeof height === 'number') setHeight(height)
      if (typeof url === 'string') run('ui.open', { url }).catch(console.error)
      if (typeof error === 'string' && error !== reported.current) {
        reported.current = error
        mutate('sessions.panel_error', { session, error }).catch(console.error)
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [session])
  return (
    <iframe
      ref={frame}
      className="agent-panel"
      title="Panel from the agent"
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      srcDoc={page}
      style={{ height }}
      onLoad={send}
    />
  )
}
