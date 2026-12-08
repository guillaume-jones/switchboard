WITH RECURSIVE lineage (session, until) AS (
  SELECT :session, coalesce((SELECT at FROM sessions.rewinds WHERE session = :session), '~')
  UNION ALL
  SELECT f.parent, min(l.until, m.at || '~')
  FROM lineage AS l
  JOIN sessions.forks AS f ON f.session = l.session
  JOIN sessions.messages AS m ON m.uuid = f.uuid
)
SELECT uuid, at, role, text, tokens, model, tool_id, tool_name, is_error FROM (
  SELECT m.rowid AS seq, m.uuid, m.at, m.role, m.text, m.tokens, m.model, m.tool_id, m.tool_name, m.is_error
  FROM sessions.messages AS m
  JOIN lineage AS l ON m.session = l.session AND m.at < l.until
  WHERE m.text IS NOT NULL AND m.text != '' AND m.text NOT LIKE '[Image: original %'
  ORDER BY m.at DESC, m.rowid DESC
  LIMIT :limit
)
ORDER BY at, seq
