import { mutate } from 'switchboard'
import { refId, refType } from 'base/lib/links'
import { newChat } from 'chat/lib/chats'

export type ProjectItem = {
  id: number
  title: string
  description: string
  folder: string | null
  scratch: string | null
}
export type ProjectLink = { ref: string; label: string | null; title: string; tone: string | null; tracked: number }

export const openProject = (client: string, id: number, title: string) =>
  mutate('ui.show', {
    client,
    id: `project:${id}`,
    title,
    component: 'projects/Project',
    props: JSON.stringify({ project: id }),
  })

/** A project as the head of a new chat's context: its scratch folder, and the dashboard an agent can add tiles to. */
export const projectContext = (item: Pick<ProjectItem, 'id' | 'title' | 'scratch'>) => ({
  ref: `project:${item.id}`,
  label: item.title,
  text: [
    `- Project: ${item.title}`,
    item.scratch && `  - Scratch folder for plans, notes and temporary scripts: ${item.scratch}`,
    `  - Project dashboard: grid \`project:${item.id}\` in the Switchboard folder ~/.switchboard (read its AGENTS.md first)`,
  ]
    .filter(Boolean)
    .join('\n'),
})

/**
 * The project's own new chat, seeded once with its description, folder and links (`workstreams_project_links`), minus
 * finished ones and those its to-dos were made for, which an agent finds from the project's own refs.
 */
export const newProjectChat = (client: string, item: ProjectItem, links: ProjectLink[]) =>
  newChat(client, {
    scope: `project-${item.id}`,
    keep: true,
    prompt: item.description.trim(),
    cwd: item.folder ?? '',
    links: [
      {
        ...projectContext(item),
        links: links
          .filter(l => refType(l.ref) !== 'session' && l.tone !== 'muted' && !l.tracked)
          .map(l => ({ ref: l.ref, label: l.label ?? l.title, text: `- ${l.label ?? l.title}: ${refId(l.ref)}` })),
      },
    ],
  })
