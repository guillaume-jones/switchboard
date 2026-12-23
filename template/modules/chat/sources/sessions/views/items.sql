-- sessions_states with what only chat's own cards need: a folder chosen by hand, unread, the model and effort picked, the tools it runs without,
-- whether it is an unopened thread, and the permission mode it runs in, if live: others resume in auto (sessions.serve).
SELECT st.id, st.agent, st.title, st.provisional, st.status, coalesce(f.cwd, st.cwd) AS cwd, st.host, st.entrypoint, st.kind, st.short_id,
  st.live, st.last_message, st.last_prompt, st.decision, st.answer, st.created, st.message_at, st.updated, st.origin,
  coalesce(st.updated_at > seen.seen_at, 1) AND st.status IN ('ready', 'question', 'failure', 'errored', 'ended') AS unread,
  m.model, e.effort, st.backend, d.tools AS disallowed, iif(st.live, pm.mode, NULL) AS permission_mode,
  st.id IN (SELECT k.session FROM sessions.forks AS k JOIN sessions.items AS p ON p.id = k.parent WHERE k.opened_at IS NULL) AS thread,
  st.hidden, st.empty
FROM sessions_states st
LEFT JOIN sessions.folders f ON f.session = st.id
LEFT JOIN sessions.seen seen ON seen.session = st.id
LEFT JOIN sessions.models m ON m.session = st.id
LEFT JOIN sessions.efforts e ON e.session = st.id
LEFT JOIN sessions.disallowed d ON d.session = st.id
LEFT JOIN sessions.permission_modes pm ON pm.session = st.id
ORDER BY st.updated DESC
