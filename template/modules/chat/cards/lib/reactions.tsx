import { createContext, useMemo } from 'react'
import { iconHtml, quote, sourceLines } from 'base/lib/markdown'
import { setDraft, useDraft } from 'base/lib/drafts'

type State = 'sent' | 'pending'
type Kind = 'agree' | 'disagree'
type Reaction = { text: string; kind: Kind }
/** A reply's blocks reacted to, by their normalized source text. */
export type Reacted = Map<string, { kind: Kind; state: State }>

export const REACTIONS = {
  agree: { icon: 'thumbsup', filled: 'thumbsup-fill', label: 'Agree', done: 'Agreed', tone: 'good' },
  disagree: { icon: 'thumbsdown', filled: 'thumbsdown-fill', label: 'Disagree', done: 'Disagreed', tone: 'bad' },
} as const
export const KINDS = Object.keys(REACTIONS) as Kind[]

/**
 * Blocks agreed or disagreed with in a chat's replies, sent or kept for the next message under `reactionsKey`, see
 * `useReactions`; `toggle` reacts to a block's text, or takes that reaction back.
 */
export const Reactions = createContext<
  { reacted: Map<string, Reacted>; toggle: (text: string, kind: Kind) => void } | undefined
>(undefined)

export const reactionsKey = (session: string) => `Composer.reactions.${session}`
const HEADINGS: Record<Kind, string> = {
  agree: 'User has agreed with the following:',
  disagree: 'User has dismissed or disagreed with the following:',
}
const BLOCK = /<reactions>\n([\s\S]*?)\n<\/reactions>(?:\n+|$)/g

/** Text as compared with a block's source: lines without trailing spaces, which `quote` drops. */
export const normalize = (text: string) =>
  text
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trim()

/** The reactions in a `reactionsKey` draft; a plain string is an agreement. */
export const pendingOf = (draft: string): Reaction[] => {
  try {
    const saved: (Reaction | string)[] = draft ? JSON.parse(draft) : []
    return saved.map(r => (typeof r === 'string' ? { text: r, kind: 'agree' } : r))
  } catch {
    return []
  }
}

/** `prompt` after a `<reactions>` block with `reactions`, or before it when it starts with a command. */
export function withReactions(reactions: Reaction[], prompt: string) {
  if (!reactions.length) return prompt
  const parts = KINDS.flatMap(kind => {
    const quotes = reactions.filter(r => r.kind === kind).map(r => quote(r.text))
    return quotes.length ? [HEADINGS[kind], ...quotes] : []
  })
  const block = `<reactions>\n${parts.join('\n\n')}\n\n</reactions>`
  if (!prompt) return block
  return /^\s?\//.test(prompt) ? `${prompt}\n\n${block}` : `${block}\n\n${prompt}`
}

/** A message's text without its `<reactions>` blocks, and the reactions in them. */
export function parseReactions(text: string) {
  const reactions: Reaction[] = []
  const rest = text.replace(BLOCK, (_, body: string) => {
    let kind: Kind = 'agree'
    for (const part of body.trim().split(/\n\s*\n/)) {
      const heading = KINDS.find(k => HEADINGS[k] === part.trim())
      if (heading) kind = heading
      else if (part.trim()) reactions.push({ text: normalize(part.replace(/^>( |$)/gm, '')), kind })
    }
    return ''
  })
  return { text: reactions.length ? rest.trim() : text, reactions }
}

/** `reactions` with `added`, each replacing the one to the same text. */
const merge = (reactions: Reaction[], added: Reaction[]) => [
  ...reactions.filter(r => !added.some(a => a.text === r.text)),
  ...added,
]

/** Moves the reactions in `text` back to session `session`'s next message, returning the rest of it. */
export function takeReactions(session: string, text: string) {
  const { text: rest, reactions } = parseReactions(text)
  if (reactions.length) setDraft(reactionsKey(session), current => JSON.stringify(merge(pendingOf(current), reactions)))
  return rest
}

type Said = { uuid: string; role: string; text: string; tool_id?: string | null }

/**
 * `Reactions` for session `session`: each reaction in a message, or kept for the next one, belongs to the latest reply
 * before it with that text.
 */
export function useReactions(session: string, messages: Said[]) {
  const key = reactionsKey(session)
  const [draft] = useDraft(key)
  const reacted = useMemo(() => {
    const byReply = new Map<string, Reacted>()
    const replies: Said[] = []
    const assign = (reactions: Reaction[], state: State) => {
      for (const { text, kind } of reactions) {
        const reply = replies.findLast(r => normalize(r.text).includes(text))
        if (!reply) continue
        if (!byReply.has(reply.uuid)) byReply.set(reply.uuid, new Map())
        byReply.get(reply.uuid)!.set(text, { kind, state })
      }
    }
    for (const m of messages)
      if (m.tool_id) continue
      else if (m.role === 'assistant') replies.push(m)
      else if (m.role === 'user') assign(parseReactions(m.text).reactions, 'sent')
    assign(pendingOf(draft), 'pending')
    return byReply
  }, [messages, draft])
  return useMemo(
    () => ({
      reacted,
      toggle: (text: string, kind: Kind) =>
        setDraft(key, current => {
          const pending = pendingOf(current)
          const next = pending.some(r => r.text === text && r.kind === kind)
            ? pending.filter(r => r.text !== text)
            : merge(pending, [{ text, kind }])
          return next.length ? JSON.stringify(next) : ''
        }),
    }),
    [reacted, key],
  )
}

const markOf = (kind: Kind, state: State) => {
  const { filled, done } = REACTIONS[kind]
  return state === 'pending'
    ? `<button type="button" class="reaction-mark block-mark" title="${done}: click to take back" aria-label="${done}: take back">${iconHtml(filled)}</button>`
    : `<span class="reaction-mark block-mark" title="${done}">${iconHtml(filled)}</span>`
}
/** Whether the source lines `lines` (`3-5`) are inside `range`. */
const within = (lines: string, range: string) => {
  const [a, b] = lines.split('-').map(Number)
  const [start, end] = range.split('-').map(Number)
  return a >= start && b <= end
}
const OPENING = /(<\w+[^>]*? data-block="(\d+-\d+)"[^>]*)>(<t[hd][^>]*>)?/g

/** `html` rendered from `source` with its blocks reacted to and those inside them tinted, and a thumb on each. */
export function markReactions(html: string, source: string, reacted?: Reacted) {
  if (!reacted?.size) return html
  const ranges = [...html.matchAll(OPENING)].flatMap(([, , lines]) => {
    const reaction = reacted.get(normalize(sourceLines(source, lines)))
    return reaction ? [{ lines, ...reaction }] : []
  })
  if (!ranges.length) return html
  return html.replace(OPENING, (all, open: string, lines: string, cell = '') => {
    const range = ranges.find(r => r.lines === lines) ?? ranges.findLast(r => within(lines, r.lines))
    if (!range) return all
    return `${open} data-reaction data-tone="${REACTIONS[range.kind].tone}">${cell}${range.lines === lines ? markOf(range.kind, range.state) : ''}`
  })
}
