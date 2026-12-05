import { useQuery, type CardProps } from 'switchboard'
import { Doc } from 'docs/lib/doc'

/** A document from the project's scratch folder, pinned to its board from `ProjectFiles`; edited in the project's preview. */
export default function ProjectDoc({ project, path }: CardProps<{ project: number; path: string }>) {
  const scratch = useQuery<{ scratch: string | null }>('workstreams_items', { id: project })?.[0]?.scratch
  return <Doc path={path} cwd={scratch} readOnly />
}
