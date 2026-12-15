import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent } from 'react'
import { Icon } from 'base/lib/icons'
import { Region, run, useQuery } from 'switchboard'
import { copyCode, quote, relativePath, renderMarkdown, sendQuote, sourceLines, TXT } from 'base/lib/markdown'
import { useBlockActions, type BlockAction } from 'base/lib/blocks'
import mermaid from './mermaid'
import { DocPath, useDocWatch } from './doc-path'
import { useDraft } from 'base/lib/drafts'
import { FindBar } from 'base/lib/find'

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
 * A Markdown file or an editable .txt file, kept current by a `docs.watch` run (useDocWatch).
 * Markdown is edited as text from the pencil; edits save with the buttons, ⌘S or ⌘↩ (`docs.save`, which also formats
 * Markdown), and a saved Markdown file shows rendered again. An unsaved edit is a draft (`useDraft`) holding the text it
 * started from. ⌘F searches the text shown, which in the textarea is highlighted on a mirror behind it.
 * Its path (see `DocPath`), as `./…` inside `cwd`, prefixes quotes of its lines (`data-doc-path`); relative links in it
 * resolve against its folder (`data-cwd`). `readOnly` shows it without its path or editing.
 */
export function Doc({ path, cwd, readOnly }: { path: string; cwd?: string | null; readOnly?: boolean }) {
  const row = useQuery<{ text: string | null; error: string | null }>('docs_files', { path })?.[0]
  const shown = relativePath(path, cwd)
  const isText = TXT.test(path)
  const isMarkdown = !isText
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
  useEffect(() => {
    if (saveRun?.state !== 'success') return
    change(null)
    setEditing(false)
    setSaveId('')
  }, [saveRun?.state])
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

  const scrollKey = `Doc.scroll:${editing || isText ? 'text' : 'rendered'}:${path}`
  const restoreScroll = useCallback(
    (el: HTMLElement | null) => {
      if (el) el.scrollTop = Number(localStorage.getItem(scrollKey)) || 0
    },
    [scrollKey],
  )
  const saveScroll = (e: UIEvent<HTMLElement>) => localStorage.setItem(scrollKey, String(e.currentTarget.scrollTop))

  const folder = path.slice(0, path.lastIndexOf('/'))

  const doc = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const blocks = useBlockActions((lines): BlockAction[] => {
    const text = sourceLines(row?.text ?? '', lines)
    const reply = () => body.current && sendQuote(body.current, quote(text, `${shown}:${lines}`))
    return [
      ...(body.current?.closest('.quote-target') ? [{ icon: 'reply' as const, label: 'Reply', run: reply }] : []),
      { icon: 'copy', label: 'Copy', menu: true, run: () => navigator.clipboard.writeText(text) },
    ]
  })
  const [finding, setFinding] = useState(false)
  const find = () => {
    setFinding(true)
    requestAnimationFrame(() => doc.current?.querySelector<HTMLInputElement>('.find-bar input')?.select())
  }
  const showRendered = useCallback(
    (el: HTMLDivElement | null) => {
      body.current = el
      restoreScroll(el)
    },
    [restoreScroll],
  )
  useEffect(() => {
    let current = true
    body.current?.querySelectorAll('code.language-mermaid').forEach(code => {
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
    <Region name="doc" actions={edit ? { find, save_file: save } : { find }}>
      <div ref={doc} tabIndex={-1} className="doc" data-read-only={readOnly || undefined}>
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
                onClick={() => (edit ? save() : setEditing(!editing))}
              >
                <Icon name={edit ? 'check' : editing ? 'eye' : 'pencil'} />
              </button>
            )}
          </div>
        )}
        {finding && (
          <FindBar
            root={body}
            deps={[editing, edit?.text ?? row?.text, html]}
            label="Search this file"
            onClose={() => setFinding(false)}
          />
        )}
        {row?.error ? (
          <div className="empty">{row.error}</div>
        ) : (isText || editing) && row?.text != null ? (
          <>
            <div ref={restoreScroll} onScroll={saveScroll} className="doc-text">
              <div ref={body} className="doc-text-mirror" aria-hidden>
                {(edit?.text ?? row.text) + ' '}
              </div>
              <textarea
                aria-label={path}
                value={edit?.text ?? row.text}
                readOnly={readOnly || saving}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                onChange={e => change({ text: e.target.value, base: edit?.base ?? row.text! })}
              />
            </div>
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
        ) : html !== false ? (
          <div
            ref={showRendered}
            onScroll={saveScroll}
            className="message"
            data-doc-path={shown}
            data-cwd={folder}
            {...blocks.handlers}
            onClick={e => copyCode(e, row!.text!)}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <div className="empty">Loading…</div>
        )}
        {blocks.overlay}
      </div>
    </Region>
  )
}
