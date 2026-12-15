import { createContext, useMemo } from 'react'
import { iconHtml, quote, sourceLines } from 'base/lib/markdown'
import { setDraft, useDraft } from 'base/lib/drafts'

type State = 'sent' | 'pending'
/** A reply's agreed blocks, by their normalized source text. */
export type Liked = Map<string, State>

/**
 * Blocks agreed with in a chat's replies, sent or kept for the next message under `reactionsKey`, see `useReactions`;
 * `toggle` agrees with a block's text or takes it back.
 */
export const Reactions = createContext<{ liked: Map<string, Liked>; toggle: (text: string) => void } | undefined>(
  undefined,
)

export const reactionsKey = (session: string) => `Composer.reactions.${session}`
const AGREED = 'User has agreed with the following:'
const BLOCK = /<reactions>\n([\s\S]*?)\n<\/reactions>(?:\n+|$)/g

/** Text as compared with a block's source: lines without trailing spaces, which `quote` drops. */
export const normalize = (text: string) =>
  text
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trim()

/** The texts agreed with in a `reactionsKey` draft. */
export const pendingOf = (draft: string): string[] => {
  try {
    return draft ? JSON.parse(draft) : []
  } catch {
    return []
  }
}

/** `prompt` after a `<reactions>` block agreeing with `agreed`, or before it when it starts with a command. */
export function withReactions(agreed: string[], prompt: string) {
  if (!agreed.length) return prompt
  const block = `<reactions>\n${AGREED}\n\n${agreed.map(text => quote(text)).join('\n\n')}\n\n</reactions>`
  if (!prompt) return block
  return /^\s?\//.test(prompt) ? `${prompt}\n\n${block}` : `${block}\n\n${prompt}`
}

/** A message's text without its `<reactions>` blocks, and the texts they agree with. */
export function parseReactions(text: string) {
  const agreed: string[] = []
  const rest = text.replace(BLOCK, (_, body: string) => {
    const quotes = body.replace(AGREED, '').trim()
    if (quotes) agreed.push(...quotes.split(/\n\s*\n/).map(quoted => normalize(quoted.replace(/^>( |$)/gm, ''))))
    return ''
  })
  return { text: agreed.length ? rest.trim() : text, agreed }
}

/** Moves the agreements in `text` back to session `session`'s next message, returning the rest of it. */
export function takeReactions(session: string, text: string) {
  const { text: rest, agreed } = parseReactions(text)
  if (agreed.length)
    setDraft(reactionsKey(session), current => JSON.stringify([...new Set([...pendingOf(current), ...agreed])]))
  return rest
}

type Said = { uuid: string; role: string; text: string; tool_id?: string | null }

/**
 * `Reactions` for session `session`: each agreement in a message, or kept for the next one, belongs to the latest reply
 * before it with that text.
 */
export function useReactions(session: string, messages: Said[]) {
  const key = reactionsKey(session)
  const [draft] = useDraft(key)
  const liked = useMemo(() => {
    const byReply = new Map<string, Liked>()
    const replies: Said[] = []
    const assign = (texts: string[], state: State) => {
      for (const text of texts) {
        const reply = replies.findLast(r => normalize(r.text).includes(text))
        if (!reply) continue
        if (!byReply.has(reply.uuid)) byReply.set(reply.uuid, new Map())
        byReply.get(reply.uuid)!.set(text, state)
      }
    }
    for (const m of messages)
      if (m.tool_id) continue
      else if (m.role === 'assistant') replies.push(m)
      else if (m.role === 'user') assign(parseReactions(m.text).agreed, 'sent')
    assign(pendingOf(draft), 'pending')
    return byReply
  }, [messages, draft])
  return useMemo(
    () => ({
      liked,
      toggle: (text: string) =>
        setDraft(key, current => {
          const agreed = pendingOf(current)
          const next = agreed.includes(text) ? agreed.filter(t => t !== text) : [...agreed, text]
          return next.length ? JSON.stringify(next) : ''
        }),
    }),
    [liked, key],
  )
}

const MARK: Record<State, string> = {
  pending: `<button type="button" class="liked-mark block-mark" title="Agreed: click to take back" aria-label="Take back agreement">${iconHtml('thumbsup-fill')}</button>`,
  sent: `<span class="liked-mark block-mark" title="Agreed">${iconHtml('thumbsup-fill')}</span>`,
}
/** Whether the source lines `lines` (`3-5`) are inside `range`. */
const within = (lines: string, range: string) => {
  const [a, b] = lines.split('-').map(Number)
  const [start, end] = range.split('-').map(Number)
  return a >= start && b <= end
}
const OPENING = /(<\w+[^>]*? data-block="(\d+-\d+)"[^>]*)>(<t[hd][^>]*>)?/g

/** `html` rendered from `source` with its agreed blocks and those inside them tinted, and a thumb on each agreed one. */
export function markLiked(html: string, source: string, liked?: Liked) {
  if (!liked?.size) return html
  const ranges = [...html.matchAll(OPENING)].flatMap(([, , lines]) => {
    const state = liked.get(normalize(sourceLines(source, lines)))
    return state ? [{ lines, state }] : []
  })
  if (!ranges.length) return html
  return html.replace(OPENING, (all, open: string, lines: string, cell = '') => {
    const range = ranges.find(r => r.lines === lines) ?? ranges.find(r => within(lines, r.lines))
    if (!range) return all
    return `${open} data-liked="${range.state}">${cell}${range.lines === lines ? MARK[range.state] : ''}`
  })
}
