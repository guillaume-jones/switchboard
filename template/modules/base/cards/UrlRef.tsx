import { type CardProps } from 'switchboard'
import { clip, PLAIN, refId } from './lib/links'

/** A `url:` ref: the link, opened in the browser. */
export default function UrlRef({ ref, label, context }: CardProps<{ ref: string; label?: string; context?: string }>) {
  const url = refId(ref)
  const text = label || url.replace(/^https?:\/\//, '')
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      title={url}
      className={context === 'chip' ? 'badge' : undefined}
      style={PLAIN}
      onClick={e => e.stopPropagation()}
    >
      {context === 'row' ? text : clip(text)}
    </a>
  )
}
