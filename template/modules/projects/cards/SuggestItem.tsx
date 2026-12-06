import { useEffect, useMemo } from 'react'
import { useQuery, type CardProps } from 'switchboard'
import { useDraft } from 'base/lib/drafts'
import { parseRef, refType, useRefTypes } from 'base/lib/links'
import type { ChatContext } from 'chat/lib/chats'

const ITEM_TYPES = ['todo', 'project']

/**
 * On grid `new-chat`: when a new chat's links or message name a ref a to-do or project links (a PR, say), adds that item
 * to its links once, unquoted, so the chat is linked to it unless its chip is removed.
 */
export default function SuggestItem({ scope }: CardProps<{ scope: string }>) {
  const [prompt] = useDraft(`${scope}prompt`)
  const [linksDraft, setLinks] = useDraft(`${scope}links`)
  const [suggested, setSuggested] = useDraft(`${scope}suggested`)
  const types = useRefTypes()
  const links: ChatContext[] = linksDraft ? JSON.parse(linksDraft) : []
  const linked = links.flatMap(l => [l.ref, ...(l.links ?? []).map(c => c.ref)])
  const mentioned = useMemo(
    () => prompt.split(/[\s<>()[\]"']+/).flatMap(word => parseRef(word, types)?.ref ?? []),
    [prompt, types],
  )
  const refs = linked.some(ref => ITEM_TYPES.includes(refType(ref)))
    ? []
    : [...new Set([...linked, ...mentioned])].sort()
  const item = useQuery<{ id: number; title: string; list: string }>('workstreams.item_for', {
    refs: JSON.stringify(refs),
  })?.[0]
  const ref = item && `${item.list === 'projects' ? 'project' : 'todo'}:${item.id}`

  useEffect(() => {
    if (!prompt && !linksDraft && suggested) setSuggested('')
  }, [prompt, linksDraft])

  useEffect(() => {
    if (!item || !ref || suggested === ref || linked.includes(ref)) return
    setSuggested(ref)
    setLinks(JSON.stringify([...links, { ref, label: item.title, text: '' }]))
  }, [ref])

  return null
}
