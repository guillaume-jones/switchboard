import { useState } from 'react'
import { mutate, useActions, useQuery } from 'switchboard'

type Entry = { key: string; value: string }
type Field = { key: string; label: string; hint: string; singleLine?: boolean }

const SECTIONS: { title: string; fields: Field[] }[] = [
  {
    title: 'Chats',
    fields: [
      {
        key: 'sessions.triage_prompt',
        label: 'Status classifier',
        hint: 'Haiku reads the last message of each turn and answers ready, question or failure.',
      },
      {
        key: 'sessions.title_prompt',
        label: 'Title writer',
        hint: 'Haiku names new chats from their first message. The reply format is added after it.',
      },
      {
        key: 'sessions.fork_note',
        label: 'Fork note',
        hint: "Starts a forked chat's first message, hidden from the transcript.",
      },
    ],
  },
  {
    title: 'Dictation',
    fields: [
      {
        key: 'voice.vocabulary',
        label: 'Vocabulary',
        hint: 'Words to expect, one per line. Applies the next time dictation starts.',
      },
    ],
  },
]

/** Prompts and word lists kept in config_entries, by section, with unsaved edits saved or reverted together. */
export default function Settings() {
  const entries = Object.fromEntries((useQuery<Entry>('config_entries') ?? []).map(e => [e.key, e]))
  const [section, setSection] = useState(SECTIONS[0].title)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const value = (key: string) => draft[key] ?? entries[key]?.value ?? ''
  const unsaved = Object.keys(draft).filter(key => draft[key] !== entries[key]?.value)
  const save = () =>
    Promise.all(unsaved.map(key => mutate('config.set', { key, value: draft[key] }))).then(
      () => setDraft({}),
      (e: Error) => setError(e.message),
    )
  const current = SECTIONS.find(s => s.title === section)!
  useActions({ save })

  return (
    <div className="settings">
      <nav>
        {SECTIONS.map(s => (
          <button
            key={s.title}
            className="ghost"
            aria-current={s.title === section || undefined}
            onClick={() => setSection(s.title)}
          >
            {s.title}
            {s.fields.some(f => unsaved.includes(f.key)) && <span className="dot" title="Unsaved" />}
          </button>
        ))}
      </nav>
      <div className="settings-body">
        <header>
          <h2>{current.title}</h2>
          <span role="status">
            {error ||
              (unsaved.length > 0 && `${unsaved.length} unsaved ${unsaved.length === 1 ? 'change' : 'changes'}`)}
          </span>
          <button className="ghost" disabled={unsaved.length === 0} onClick={() => setDraft({})}>
            Revert
          </button>
          <button className="primary" disabled={unsaved.length === 0} onClick={save} title="Save (⌘S)">
            Save
          </button>
        </header>
        {current.fields.map(f => (
          <div key={f.key} className="setting">
            <div className="setting-head">
              <label htmlFor={f.key}>{f.label}</label>
            </div>
            <div className="hint">{f.hint}</div>
            {f.singleLine ? (
              <input id={f.key} value={value(f.key)} onChange={e => setDraft({ ...draft, [f.key]: e.target.value })} />
            ) : (
              <textarea
                id={f.key}
                spellCheck={false}
                value={value(f.key)}
                onChange={e => setDraft({ ...draft, [f.key]: e.target.value })}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
