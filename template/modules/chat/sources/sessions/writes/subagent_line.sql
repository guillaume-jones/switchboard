INSERT INTO sessions.subagents (id, session, activity, started_at, updated_at, done, model, effort, cwd, tokens, status, status_at)
SELECT id, session, activity, at, at, done, model, effort, cwd, tokens, status, iif(status IS NULL, NULL, unixepoch(at, 'subsec') * 1000) FROM (
  SELECT l.value ->> '$.agentId' AS id, l.value ->> '$.sessionId' AS session, l.value ->> '$.timestamp' AS at,
    CASE l.value ->> '$.type'
      WHEN 'assistant' THEN l.value ->> '$.message.stop_reason' IS 'end_turn' OR EXISTS (
        SELECT 1 FROM json_each(l.value, '$.message.content') AS c
        WHERE json_type(l.value, '$.message.content') = 'array' AND c.value ->> '$.name' = 'SubagentHandback')
      WHEN 'user' THEN CASE WHEN NOT EXISTS (
        SELECT 1 FROM json_each(l.value, '$.message.content') AS c
        WHERE json_type(l.value, '$.message.content') = 'array' AND c.value ->> '$.type' = 'tool_result') THEN 0 END
    END AS done,
    iif(l.value ->> '$.isApiErrorMessage', 'errored', NULL) AS status,
    nullif(l.value ->> '$.message.model', '<synthetic>') AS model, l.value ->> '$.effort' AS effort, l.value ->> '$.cwd' AS cwd,
    nullif(l.value ->> '$.message.usage.input_tokens' + l.value ->> '$.message.usage.cache_creation_input_tokens'
      + l.value ->> '$.message.usage.cache_read_input_tokens' + l.value ->> '$.message.usage.output_tokens', 0) AS tokens,
    (SELECT trim((c.value ->> '$.name') || ' ' || coalesce(c.value ->> '$.input.description', c.value ->> '$.input.command',
        c.value ->> '$.input.file_path', c.value ->> '$.input.pattern', c.value ->> '$.input.query', c.value ->> '$.input.url', c.value ->> '$.input.skill', ''))
      FROM json_each(l.value, '$.message.content') AS c
      WHERE l.value ->> '$.type' = 'assistant' AND json_type(l.value, '$.message.content') = 'array' AND c.value ->> '$.type' = 'tool_use'
      ORDER BY c.key DESC LIMIT 1) AS activity
  FROM json_each(:payload) AS l
  WHERE l.value -> '$.attachment.forwardedIntent' IS NULL
)
WHERE id IS NOT NULL AND session IN (SELECT session FROM sessions.transcripts)
ON CONFLICT (id) DO UPDATE SET
  activity = coalesce(excluded.activity, activity),
  started_at = coalesce(started_at, excluded.started_at),
  updated_at = coalesce(excluded.updated_at, updated_at),
  done = coalesce(excluded.done, done),
  model = coalesce(excluded.model, model),
  effort = coalesce(excluded.effort, effort),
  cwd = coalesce(excluded.cwd, cwd),
  tokens = coalesce(excluded.tokens, tokens),
  status = CASE
    WHEN excluded.status IS NOT NULL THEN excluded.status
    WHEN unixepoch(excluded.updated_at, 'subsec') * 1000 > status_at THEN NULL
    ELSE status
  END,
  status_at = coalesce(excluded.status_at, status_at)
