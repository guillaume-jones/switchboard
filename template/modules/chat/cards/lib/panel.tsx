import { useEffect, useMemo, useRef, useState } from 'react'

const VARS = ['bg', 'panel', 'raised', 'fg', 'muted', 'border', 'accent', 'info', 'good', 'warn', 'bad', 'radius']

/**
 * Goes before the agent's page: blocks the network and links, sets the theme, calls the page's `render(data)` with each
 * version of its data, shows its errors in it and reports its height.
 */
const head = () => {
  const theme = getComputedStyle(document.documentElement)
  return `<!doctype html><meta charset="utf-8"><base target="_blank">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">
<style>
:root { color-scheme: dark; ${VARS.map(name => `--${name}: ${theme.getPropertyValue(`--${name}`)};`).join(' ')}
  font: 13px/1.45 ${theme.fontFamily}; color: var(--fg); scrollbar-color: #ffffff40 transparent }
body { margin: 0; padding: 8px 10px; overflow-wrap: anywhere }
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
  const fail = message => {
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
    if (e.source !== parent || !e.data) return
    document.getElementById('panel-error')?.remove()
    try {
      window.render?.(JSON.parse(e.data))
    } catch (error) {
      fail(String(error))
    }
  })
  new ResizeObserver(() => parent.postMessage({ height: document.documentElement.offsetHeight }, '*')).observe(document.documentElement)
}
</script>
`
}

/** The page a chat's agent keeps under the header (sessions.panel), sandboxed since any script in the app can start commands. */
export function Panel({ html, data }: { html: string; data: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(0)
  const page = useMemo(() => head() + html, [html])
  const send = () => frame.current?.contentWindow?.postMessage(data, '*')
  useEffect(send, [data])
  useEffect(() => {
    const resize = (e: MessageEvent) => {
      if (e.source === frame.current?.contentWindow && typeof e.data?.height === 'number') setHeight(e.data.height)
    }
    window.addEventListener('message', resize)
    return () => window.removeEventListener('message', resize)
  }, [])
  return (
    <iframe
      ref={frame}
      className="agent-panel"
      title="Panel from the agent"
      sandbox="allow-scripts"
      srcDoc={page}
      style={{ height }}
      onLoad={send}
    />
  )
}
