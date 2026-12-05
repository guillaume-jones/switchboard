// Written by the app on start. Cards import from "switchboard"; react and react/jsx-runtime are also provided.
declare module 'switchboard' {
  import type { ReactElement, ReactNode } from 'react'

  export type Row = Record<string, any>
  export type Params = Record<string, unknown>
  export type Size = 'compact' | 'full'
  export type CardProps<P = {}> = P & { size: Size; slot?: string }

  /**
   * View (`prs_items`, params are equality filters), query (`prs.search`) or index (`prs.find`, params `q`, `limit` and
   * keyword filters). Live; undefined until loaded; throws on error.
   */
  export function useQuery<T extends Row = Row>(name: string, params?: Params): T[] | undefined
  /** Calls a writer (`prs.dismiss`); resolves to the number of changed rows, rejects with an Error. */
  export function mutate(name: string, params?: Params): Promise<number>
  /** Starts a command (`prs.fix-ci`); resolves to the run id, rejects with an Error. */
  export function run(name: string, args?: Params): Promise<string>
  /**
   * Attaches to the terminal of a run of a `pty` command, from the desktop or another device. `data` gets its output,
   * starting with recent output; `close` is called once, with an error if it never opened. The run is hung up once no
   * card has been attached for 30 s.
   */
  export function pty(
    run: string,
    on: { open?: () => void; data: (bytes: Uint8Array) => void; close: (error?: Error) => void },
  ): { write: (text: string) => void; resize: (cols: number, rows: number) => void; close: () => void }
  /**
   * The desktop's default microphone, captured natively so it starts at once; undefined on other devices. `data` gets
   * 16 kHz mono samples about every 0.1 s. After `stop`, it gets what is left, then `close` is called once, with an
   * error if the microphone never opened.
   */
  export const microphone:
    | ((on: { data: (samples: Int16Array) => void; close: (error?: Error) => void }) => { stop: () => void })
    | undefined
  /**
   * The desktop's reachability from another device; always `online` on the desktop. Reconnecting and offline, the board
   * shows the last data seen, as of `asOf` (ms since epoch), and queues writes and runs.
   */
  export function useConnection(): { state: 'online' | 'reconnecting' | 'offline'; asOf: number | undefined }
  /** Qualified names (`<module>/<Card>`) of every card, updated when cards are added or removed. */
  export function useCards(): string[]
  /** Sets this card's context variables, read by key bindings (`{selected}`). null or undefined means missing. */
  export function useExpose(vars: Record<string, unknown>): void
  /**
   * Registers this card's actions, which key bindings call by name (`"action": "send"`, or `"Card.send"`) and the palette
   * lists. Each gets the binding's args and the key or mouse event that fired it (none from the palette). Leave an
   * action out to disable its bindings, like a variable that is missing.
   */
  export function useActions(actions: Record<string, (args: Params, event?: KeyboardEvent | MouseEvent) => void>): void
  /**
   * Wraps part of a card, like a message box, that joins the context stack as `region:<name>` while focus is inside it,
   * with its own variables and actions (`useActions` inside it registers there too). In a text field, keys without
   * cmd, ctrl or alt reach only bindings whose context names a region.
   */
  export function Region(props: {
    name: string
    vars?: Record<string, unknown>
    actions?: Record<string, (args: Params, event?: KeyboardEvent | MouseEvent) => void>
    children: ReactNode
  }): ReactElement
  /**
   * The only way to render another card. `component` is `<module>/<Card>`; a short name resolves within the calling card's
   * module. `id` keys per-slot state such as grid geometry; the card receives it as `slot`.
   */
  export function CardSlot(props: { component: string; props?: Params; size?: Size; id?: string }): ReactNode
  /**
   * Renders a ref (`<type>:<id>`, e.g. `pr:4812`) with the renderer card of its type in `core_ref_types`, which receives
   * `ref`, `context`, `label`, `title`, `status` and `tone`; else shows `label`, `title` or the raw ref. Pass the `title`,
   * `status` and `tone` a list already joined from `core_ref_details`: only a ref given no `title` subscribes to its type's
   * view for them, so a list of refs costs one query rather than one per ref.
   */
  export function Ref(props: {
    ref: string
    context?: string
    label?: string | null
    title?: string | null
    status?: string | null
    tone?: string | null
    size?: Size
  }): ReactElement
}
