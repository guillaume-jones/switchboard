import { useEffect, useLayoutEffect, useMemo, type CSSProperties } from 'react'
import { CardSlot, run, useConnection } from 'switchboard'
import { animateDetails } from './lib/disclosure'
import { ImagePeek } from './lib/sessions'
import { THEME, useMobile } from './lib/theme'

/** Opaque, so iOS extends its colour into the status bar instead of blurring the content below it. */
const TOP_EDGE: CSSProperties = {
  position: 'sticky',
  top: 0,
  flexShrink: 0,
  height: 'var(--top-edge, 0px)',
  background: 'var(--bg)',
}

/** The `Boards` shell; boards become a list on phones. */
export default function Root() {
  const mobile = useMobile()
  useLayoutEffect(() => void document.documentElement.toggleAttribute('data-mobile', mobile), [mobile])
  useEffect(() => {
    document.addEventListener('click', animateDetails, true)
    return () => document.removeEventListener('click', animateDetails, true)
  }, [])
  useEffect(() => {
    if (mobile) return
    const open = (e: MouseEvent) => {
      const link = e.composedPath().find((el): el is HTMLAnchorElement => el instanceof HTMLAnchorElement && !!el.href)
      if (!link || !/^(https?:|mailto:)/i.test(link.href)) return
      e.preventDefault()
      run('ui.open', { url: link.href }).catch(console.error)
    }
    document.addEventListener('click', open, true)
    return () => document.removeEventListener('click', open, true)
  }, [mobile])
  const connection = useConnection().state
  const boards = useMemo(() => ({ client: mobile ? 'mobile' : 'desktop' }), [mobile])
  return (
    <div style={{ display: 'flex', flexDirection: 'column', position: 'fixed', inset: 0 }}>
      <style>{THEME}</style>
      <div style={TOP_EDGE} />
      {connection !== 'online' && <div className={`connection ${connection}`} />}
      <main style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <CardSlot component="Boards" id="boards" props={boards} />
      </main>
      <ImagePeek />
    </div>
  )
}
