import { useState } from 'react'
import { mutate, useActions, useQuery } from 'switchboard'

type Entry = { key: string; value: string }
type Field = {
  key: string
  label: string
  section: string
  hint: string
  kind: 'text' | 'multiline'
  default_value: string | null
  position: number
}

const isSwitch = (field: Field) => field.default_value === 'on' || field.default_value === 'off'

/** Every module's settings (`core_settings`), with a switch for those that are `on` or `off` by default, kept in config_entries, by section, with unsaved edits saved or reverted together. */
export default function Settings() {
  const entries = Object.fromEntries((useQuery<Entry>('config_entries') ?? []).map(e => [e.key, e]))
  const fields = [...(useQuery<Field>('core_settings') ?? [])].sort((a, b) => a.position - b.position)
  const sections = [...new Set(fields.map(f => f.section))].map(title => ({
    title,
    fields: fields.filter(f => f.section === title),
  }))
  const [chosen, setSection] = useState<string>()
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const value = (key: string) => draft[key] ?? entries[key]?.value ?? ''
  const unsaved = Object.keys(draft).filter(key => draft[key] !== entries[key]?.value)
  const save = () =>
    Promise.all(unsaved.map(key => mutate('config.set', { key, value: draft[key] }))).then(
      () => setDraft({}),
      (e: Error) => setError(e.message),
    )
  const current = sections.find(s => s.title === chosen) ?? sections[0]
  const section = current?.title
  useActions({ save })

  return (
    <div className="settings">
      <nav>
        {sections.map(s => (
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
          <h2>{current?.title}</h2>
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
        {current?.fields.map(f => (
          <div key={f.key} className="setting">
            <div className="setting-head">
              <label htmlFor={f.key}>{f.label}</label>
              {isSwitch(f) && (
                <input
                  id={f.key}
                  type="checkbox"
                  role="switch"
                  checked={value(f.key) === 'on'}
                  onChange={e => setDraft({ ...draft, [f.key]: e.target.checked ? 'on' : 'off' })}
                />
              )}
            </div>
            <div className="hint">{f.hint}</div>
            {isSwitch(f) ? null : f.kind === 'text' ? (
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
