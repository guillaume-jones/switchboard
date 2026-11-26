import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from './icons'
import { Region, run, useQuery } from 'switchboard'
import { copyCode, HTML, relativePath, renderMarkdown, TXT } from './markdown'
import mermaid from './mermaid'
import { DocPath, useDocWatch } from './doc-path'
import { useDraft } from './sessions'

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  suppressErrorRendering: true,
  gantt: { fontSize: 13, sectionFontSize: 13 },
  theme: 'base',
  themeVariables: {
    darkMode: true,
    fontFamily: 'inherit',
    background: '#1f2228',
    primaryColor: '#1d3349',
    primaryTextColor: '#f4f2ec',
    primaryBorderColor: '#5aa9e6',
    lineColor: '#9b988f',
    secondaryColor: '#2e2747',
    secondaryBorderColor: '#a78bfa',
    tertiaryColor: '#16181c',
    clusterBkg: '#1a1d23',
    clusterBorder: '#a78bfa',
  },
})
let diagrams = 0

/**
 * A Markdown file, an editable .txt file, or an HTML file rendered whole in a sandboxed frame, kept current by a `docs.watch` run (useDocWatch).
 * Markdown is edited as text from the pencil; edits save with the button, ⌘S or ⌘↩ (`docs.save`), and a Markdown file's
 * check button saves and shows it rendered. An unsaved edit is a draft (`useDraft`) holding the text it started from.
 * Its path (see `DocPath`), as `./…` inside `cwd`, prefixes quotes of its lines (`data-doc-path`); relative links in it
 * resolve against its folder (`data-cwd`). `readOnly` shows it without its path or editing.
 */
export function Doc({ path, cwd, readOnly }: { path: string; cwd?: string | null; readOnly?: boolean }) {
  const row = useQuery<{ text: string | null; error: string | null }>('docs_files', { path })?.[0]
  const shown = relativePath(path, cwd)
  const isHtml = HTML.test(path)
  const isText = TXT.test(path)
  const isMarkdown = !isHtml && !isText
  const [editRequested, setEditing] = useState(false)
  const [draft, setDraft] = useDraft(`Doc.edit:${path}`)
  const edit: { text: string; base: string } | null = draft ? JSON.parse(draft) : null
  const editing = !readOnly && (editRequested || !!edit)
  const [error, setError] = useState('')
  const [saveId, setSaveId] = useState('')
  const saveRun = useQuery<{ state: string; summary: string | null }>('core_runs', { id: saveId })?.[0]
  const saving = !!saveId && (!saveRun || ['queued', 'running'].includes(saveRun.state))
  const change = (next: typeof edit) => setDraft(next ? JSON.stringify(next) : '')
  useEffect(() => {
    if (edit && edit.text === row?.text) change(null)
  }, [draft, row?.text])
  const save = () => {
    if (!edit || saving) return
    setError('')
    run('docs.save', { path, content: edit.text, base: edit.base }).then(setSaveId, (e: Error) => setError(e.message))
  }
  const revert = () => {
    change(null)
    setError('')
    setSaveId('')
  }
  const failed = error || (edit && saveRun?.state === 'failure' && (saveRun.summary || 'Saving failed'))
  const html = useMemo(
    () => row?.text != null && isMarkdown && !editing && renderMarkdown(row.text, false),
    [row?.text, isMarkdown, editing],
  )

  const rendered = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let current = true
    rendered.current?.querySelectorAll('code.language-mermaid').forEach(code => {
      const block = code.closest('.code-block')!
      mermaid.render(`mermaid-${++diagrams}`, code.textContent ?? '').then(
        ({ svg }) => {
          if (!current) return
          const diagram = document.createElement('div')
          diagram.className = 'mermaid'
          diagram.innerHTML = svg
          const graphic = diagram.querySelector('svg')
          const naturalWidth = parseFloat(graphic?.style.maxWidth ?? '')
          if (graphic && naturalWidth) graphic.style.minWidth = `${naturalWidth * 0.75}px`
          block.replaceWith(diagram)
        },
        (e: Error) => {
          if (!current) return
          const error = block.appendChild(document.createElement('div'))
          error.className = 'mermaid-error'
          error.textContent = `Diagram error: ${e.message.split('\n')[0]}`
        },
      )
    })
    return () => {
      current = false
    }
  }, [html])

  useDocWatch(path)

  return (
    <Region name="doc" actions={edit ? { save_file: save } : {}}>
      <div className="doc" data-read-only={readOnly || undefined}>
        {!readOnly && (
          <div className="doc-head">
            <DocPath path={path} cwd={cwd} />
            {isMarkdown && row?.text != null && (
              <button
                type="button"
                className="icon ghost"
                title={edit ? 'Save and show rendered' : editing ? 'Show rendered' : 'Edit'}
                aria-label={edit ? 'Save and show rendered' : editing ? 'Show rendered' : 'Edit'}
                aria-pressed={editing}
                disabled={saving}
                onClick={() => {
                  save()
                  setEditing(!editing)
                }}
              >
                <Icon name={edit ? 'check' : editing ? 'eye' : 'pencil'} />
              </button>
            )}
          </div>
        )}
        {row?.error ? (
          <div className="empty">{row.error}</div>
        ) : (isText || editing) && row?.text != null ? (
          <>
            <textarea
              className="doc-text"
              aria-label={path}
              value={edit?.text ?? row.text}
              readOnly={readOnly || saving}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={e => change({ text: e.target.value, base: edit?.base ?? row.text! })}
            />
            {edit && (
              <div className="doc-edit-bar">
                <span role="status">{failed || (saving ? 'Saving…' : 'Unsaved')}</span>
                <button type="button" className="ghost" disabled={saving} onClick={revert}>
                  Revert
                </button>
                <button type="button" className="primary" disabled={saving} onClick={save}>
                  Save
                </button>
              </div>
            )}
          </>
        ) : isHtml && row?.text != null ? (
          <iframe className="doc-frame" title={shown} sandbox="allow-scripts" srcDoc={row.text} />
        ) : html !== false ? (
          <div
            ref={rendered}
            className="message"
            data-doc-path={shown}
            data-cwd={path.slice(0, path.lastIndexOf('/'))}
            onClick={e => copyCode(e, row!.text!)}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <div className="empty">Loading…</div>
        )}
      </div>
    </Region>
  )
}
