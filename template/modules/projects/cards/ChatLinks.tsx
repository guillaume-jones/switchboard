import { useQuery, type CardProps } from 'switchboard'
import { LinkChips, useRefTypes, type Link } from 'base/lib/links'

/** The projects a chat belongs to, and the links it inherits from its to-dos and projects, as chips. */
export default function ChatLinks({ session }: CardProps<{ session: string }>) {
  const links = useQuery<Link>('workstreams_chat_links', { chat: `session:${session}` }) ?? []
  const types = useRefTypes()
  return links.length ? <LinkChips links={links} types={types} /> : null
}
