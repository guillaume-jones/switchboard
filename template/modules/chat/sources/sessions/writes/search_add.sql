INSERT OR IGNORE INTO sessions.search_texts (uuid, session, at, role, text)
SELECT uuid, session, at, role,
  iif(instr(text, 'Sent by the user from Switchboard:' || char(10) || char(10)) > 0,
    substr(text, instr(text, 'Sent by the user from Switchboard:') + 36), text)
FROM (
  SELECT m.value ->> '$.uuid' AS uuid, m.value ->> '$.sessionId' AS session, m.value ->> '$.timestamp' AS at,
    m.value ->> '$.type' AS role,
    CASE json_type(m.value, '$.message.content')
      WHEN 'text' THEN iif(instr(m.value ->> '$.message.content', '<system-reminder>' || char(10) || 'Switchboard: message sent at ') > 0, rtrim(substr(m.value ->> '$.message.content', 1, instr(m.value ->> '$.message.content', '<system-reminder>' || char(10) || 'Switchboard: message sent at ') - 1), char(10)), m.value ->> '$.message.content')
      WHEN 'array' THEN (
        SELECT group_concat(c.value ->> '$.text', char(10) || char(10)) FROM json_each(m.value, '$.message.content') AS c
        WHERE c.value ->> '$.type' = 'text' AND c.value ->> '$.text' NOT LIKE '<system-reminder>%'
      )
    END AS text
  FROM json_each(:payload) AS m
  WHERE m.value ->> '$.type' IN ('user', 'assistant') AND m.value ->> '$.uuid' IS NOT NULL
    AND NOT coalesce(m.value ->> '$.isSidechain', 0) AND NOT coalesce(m.value ->> '$.isMeta', 0)
    AND NOT coalesce(m.value ->> '$.isCompactSummary', 0)
)
WHERE trim(coalesce(text, '')) <> '' AND text NOT LIKE '<local-command-%' AND text NOT LIKE '<command-%'
  AND text NOT LIKE '<system-reminder>%' AND text NOT LIKE '[Request interrupted by user%';
INSERT OR IGNORE INTO sessions.search_files (session, path, tool, at)
SELECT m.value ->> '$.sessionId', coalesce(c.value ->> '$.input.file_path', c.value ->> '$.input.notebook_path'),
  c.value ->> '$.name', m.value ->> '$.timestamp'
FROM json_each(:payload) AS m
JOIN json_each(iif(json_type(m.value, '$.message.content') = 'array', m.value -> '$.message.content', '[]')) AS c
WHERE m.value ->> '$.type' = 'assistant' AND m.value ->> '$.sessionId' IS NOT NULL
  AND c.value ->> '$.type' = 'tool_use' AND c.value ->> '$.name' IN ('Write', 'Edit', 'MultiEdit', 'NotebookEdit')
  AND coalesce(c.value ->> '$.input.file_path', c.value ->> '$.input.notebook_path') IS NOT NULL;
INSERT OR IGNORE INTO sessions.search_commands (id, session, at, cwd, command)
SELECT c.value ->> '$.id', m.value ->> '$.sessionId', m.value ->> '$.timestamp', m.value ->> '$.cwd', c.value ->> '$.input.command'
FROM json_each(:payload) AS m
JOIN json_each(iif(json_type(m.value, '$.message.content') = 'array', m.value -> '$.message.content', '[]')) AS c
WHERE m.value ->> '$.type' = 'assistant' AND m.value ->> '$.sessionId' IS NOT NULL
  AND c.value ->> '$.type' = 'tool_use' AND c.value ->> '$.name' = 'Bash' AND c.value ->> '$.id' IS NOT NULL
  AND c.value ->> '$.input.command' IS NOT NULL;
INSERT OR IGNORE INTO sessions.search_providers (session, provider)
SELECT DISTINCT m.value ->> '$.sessionId', iif(m.value ->> '$.message.id' LIKE 'msg\_bdrk\_%' ESCAPE '\', 'bedrock', 'anthropic')
FROM json_each(:payload) AS m
WHERE m.value ->> '$.type' = 'assistant' AND m.value ->> '$.sessionId' IS NOT NULL AND m.value ->> '$.message.id' LIKE 'msg\_%' ESCAPE '\'
