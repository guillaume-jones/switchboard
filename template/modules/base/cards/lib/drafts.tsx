import { useEffect, useSyncExternalStore } from 'react'
import { mutate, useQuery } from 'switchboard'

const SAVE_DELAY = 500
/**
 * Local edits to drafts, saved to `ui.draft_set` once typing pauses and dropped once `ui_drafts` shows them,
 * so typing never waits on a round trip and an echo of an older save never overwrites newer text.
 */
type Edit = { text: string; sent: Set<string>; saved: boolean; timer?: ReturnType<typeof setTimeout> }
const edits = new Map<string, Edit>()
const stored = new Map<string, string>()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach(listener => listener())
const subscribeToEdits = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const readDraft = (key: string) => edits.get(key)?.text ?? stored.get(key) ?? ''

/** Drops a saved edit once its text is stored, or once another client stores something else (`changed`). */
function settle(key: string, changed: boolean) {
  const edit = edits.get(key)
  const value = stored.get(key) ?? ''
  if (!edit?.saved || (value !== edit.text && (!changed || edit.sent.has(value)))) return
  edits.delete(key)
  emit()
}

function save(key: string) {
  const edit = edits.get(key)
  if (!edit) return
  clearTimeout(edit.timer)
  edit.timer = undefined
  const { text } = edit
  edit.sent.add(text)
  mutate('ui.draft_set', { key, text }).then(
    () => {
      if (edits.get(key) !== edit || edit.text !== text || edit.timer) return
      edit.saved = true
      settle(key, false)
    },
    () => undefined,
  )
}

export function setDraft(key: string, next: string | ((current: string) => string)) {
  const text = typeof next === 'function' ? next(readDraft(key)) : next
  const edit = edits.get(key) ?? { text, sent: new Set<string>(), saved: false }
  clearTimeout(edit.timer)
  Object.assign(edit, { text, saved: false, timer: setTimeout(() => save(key), text ? SAVE_DELAY : 0) })
  edits.set(key, edit)
  emit()
}

/** A text value stored in `ui_drafts` under `key`, so it survives reloads and follows you across cards and devices. */
export function useDraft(key: string) {
  const rows = useQuery<{ text: string }>('ui_drafts', { key })
  const value = rows && (rows[0]?.text ?? '')
  useEffect(() => {
    if (value === undefined) return
    stored.set(key, value)
    settle(key, true)
  }, [key, value])
  useEffect(() => {
    const flush = () => edits.forEach((edit, key) => edit.timer && save(key))
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [])
  const edit = useSyncExternalStore(subscribeToEdits, () => edits.get(key)?.text)
  return [edit ?? value ?? '', (next: string | ((current: string) => string)) => setDraft(key, next)] as const
}
