import { mutate } from 'switchboard'

/** `new:<scope>`: a new chat with its own drafts, such as a project's. */
export const NEW_CHAT = 'new:'

/** Shows `session` ('' for a new chat, `new:<scope>` for a scoped one) on the client's chat board. */
export const openChat = (client: string, session: string) =>
  mutate('ui.show', {
    client,
    id: `chat-${client}`,
    title: 'Chat',
    component: 'chat/Transcript',
    props: JSON.stringify({ session: session || null }),
  })

/**
 * What a new chat is about: `ref` is recorded with the session once it starts, `text` heads its first message (an empty
 * one adds no line, so the ref is only recorded and shown as a chip).
 */
export type ChatContext = { ref: string; label: string; text: string; links?: ChatContext[] }

/**
 * Opens a new chat with its drafts set: under `new:<scope>` when given, else the unscoped new chat. With `keep`, drafts
 * already written are kept, so reopening a project's new chat does not clobber it.
 */
export async function newChat(
  client: string,
  {
    scope = '',
    prompt = '',
    cwd = '',
    links = [],
    keep = false,
  }: { scope?: string; prompt?: string; cwd?: string; links?: ChatContext[]; keep?: boolean },
) {
  const prefix = scope ? `NewChat.${scope}.` : 'NewChat.'
  const write = keep ? 'ui.draft_init' : 'ui.draft_set'
  await mutate(write, { key: `${prefix}prompt`, text: prompt })
  await mutate(write, { key: `${prefix}links`, text: links.length ? JSON.stringify(links) : '' })
  await mutate(write, { key: `${prefix}cwd`, text: cwd })
  return openChat(client, scope ? NEW_CHAT + scope : '')
}
