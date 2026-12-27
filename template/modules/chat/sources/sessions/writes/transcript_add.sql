INSERT OR IGNORE INTO sessions.messages (uuid, session, at, role, tokens, model, tool_id, tool_name, is_error, text)
SELECT uuid, session, at, role, tokens, model, tool_id, tool_name, is_error,
  CASE
    WHEN role = 'user' AND instr(text, 'Sent by the user from Switchboard:' || char(10) || char(10)) > 0 THEN
      substr(text, instr(text, 'Sent by the user from Switchboard:') + 36)
    WHEN text LIKE '<command-%' AND instr(text, '<command-name>') > 0 THEN trim(
      substr(text, instr(text, '<command-name>') + 14, instr(text, '</command-name>') - instr(text, '<command-name>') - 14) || ' ' ||
      iif(instr(text, '<command-args>') > 0,
        substr(text, instr(text, '<command-args>') + 14, instr(text, '</command-args>') - instr(text, '<command-args>') - 14), ''))
    WHEN role = 'notification' AND instr(text, '<summary>') > 0 THEN
      substr(text, instr(text, '<summary>') + 9, instr(text, '</summary>') - instr(text, '<summary>') - 9)
    WHEN role = 'command' THEN trim(replace(replace(replace(replace(text,
      '<local-command-stdout>', ''), '</local-command-stdout>', ''), '<local-command-stderr>', ''), '</local-command-stderr>', ''))
    ELSE text
  END
FROM (
  SELECT m.value ->> '$.uuid' AS uuid, m.value ->> '$.parentUuid' AS parent, m.session,
    iif(m.value ->> '$.type' = 'attachment', coalesce((
      SELECT strftime('%Y-%m-%dT%H:%M:%fZ', max(t), '+0.001 seconds') FROM (
        SELECT p.value ->> '$.timestamp' AS t FROM json_each(:payload) AS p WHERE p.key < m.key
        UNION ALL
        SELECT max(at) FROM sessions.messages WHERE m.key = 0 AND session = m.session
      ) HAVING max(t) > m.value ->> '$.timestamp'
    ), m.value ->> '$.timestamp'), m.value ->> '$.timestamp') AS at,
    CASE
      WHEN m.value ->> '$.isCompactSummary' THEN 'compact'
      WHEN m.value ->> '$.rowSource' = 'harness' AND m.content ->> '$[0].text' LIKE '[Request interrupted by user%' THEN 'interrupted'
      WHEN m.value ->> '$.sourceToolUseID' IS NOT NULL THEN 'skill'
      WHEN m.value ->> '$.type' = 'system' OR m.content ->> '$' LIKE '<local-command-std%' THEN 'command'
      WHEN m.origin ->> '$.kind' = 'task-notification' OR m.value ->> '$.attachment.commandMode' = 'task-notification' THEN 'notification'
      WHEN m.value ->> '$.wakeupSource' IS NOT NULL THEN 'wakeup'
      WHEN m.value ->> '$.turnOrigin' = 'system' THEN 'idle'
      WHEN m.origin ->> '$.from' = 'switchboard' THEN 'user'
      WHEN m.origin ->> '$.kind' = 'peer' THEN iif(m.origin ->> '$.handback', 'subagent', 'peer')
      WHEN m.value ->> '$.type' = 'attachment' THEN 'user'
      WHEN m.content ->> '$[0].type' = 'thinking' THEN 'thinking'
      ELSE m.value ->> '$.type'
    END AS role,
    m.value ->> '$.message.usage.input_tokens' + m.value ->> '$.message.usage.cache_creation_input_tokens'
      + m.value ->> '$.message.usage.cache_read_input_tokens' + m.value ->> '$.message.usage.output_tokens' AS tokens,
    m.value ->> '$.message.model' AS model,
    iif(json_type(m.content) = 'array', (SELECT coalesce(c.value ->> '$.id', c.value ->> '$.tool_use_id') FROM json_each(m.content) AS c
      WHERE c.value ->> '$.type' IN ('tool_use', 'tool_result') LIMIT 1), NULL) AS tool_id,
    iif(json_type(m.content) = 'array', (SELECT c.value ->> '$.name' FROM json_each(m.content) AS c
      WHERE c.value ->> '$.type' = 'tool_use' LIMIT 1), NULL) AS tool_name,
    iif(json_type(m.content) = 'array', (SELECT c.value ->> '$.is_error' FROM json_each(m.content) AS c
      WHERE c.value ->> '$.type' = 'tool_result' LIMIT 1), NULL) AS is_error,
    CASE
      WHEN m.origin ->> '$.kind' = 'peer' AND m.origin ->> '$.from' IS NOT 'switchboard' THEN
        coalesce(m.origin ->> '$.handbackReportText', m.origin ->> '$.body')
      WHEN m.value ->> '$.type' = 'system' THEN m.value ->> '$.content'
      WHEN json_type(m.content) = 'text' THEN iif(m.value ->> '$.type' <> 'assistant', (
        WITH RECURSIVE sent(head, rest, at) AS (
          SELECT '', m.content ->> '$', instr(m.content ->> '$', char(10, 10) || '<system-reminder>Sent at ')
          UNION ALL
          SELECT head || substr(rest, 1, at - 1 + iif(skip.value = 53, 0, 27)), substr(rest, at + skip.value),
            instr(substr(rest, at + skip.value), char(10, 10) || '<system-reminder>Sent at ')
          FROM sent, json_each(json_array(iif(substr(rest, at + 27, 26) GLOB '[0-9][0-9]:[0-9][0-9]:[0-9][0-9]</system-reminder>'
            AND substr(rest, at + 53, 1) IN ('', char(10)), 53, 27))) AS skip
          WHERE at > 0
        )
        SELECT head || rest FROM sent WHERE at = 0
      ), m.content ->> '$')
      ELSE (
        SELECT group_concat(CASE c.value ->> '$.type'
          WHEN 'text' THEN iif(c.value ->> '$.text' LIKE '<system-reminder>%', NULL, iif(m.value ->> '$.type' <> 'assistant', (
        WITH RECURSIVE sent(head, rest, at) AS (
          SELECT '', c.value ->> '$.text', instr(c.value ->> '$.text', char(10, 10) || '<system-reminder>Sent at ')
          UNION ALL
          SELECT head || substr(rest, 1, at - 1 + iif(skip.value = 53, 0, 27)), substr(rest, at + skip.value),
            instr(substr(rest, at + skip.value), char(10, 10) || '<system-reminder>Sent at ')
          FROM sent, json_each(json_array(iif(substr(rest, at + 27, 26) GLOB '[0-9][0-9]:[0-9][0-9]:[0-9][0-9]</system-reminder>'
            AND substr(rest, at + 53, 1) IN ('', char(10)), 53, 27))) AS skip
          WHERE at > 0
        )
        SELECT head || rest FROM sent WHERE at = 0
      ), c.value ->> '$.text'))
          WHEN 'tool_use' THEN '→ ' || (c.value ->> '$.name') || ' ' || substr(c.value ->> '$.input', 1,
            iif(c.value ->> '$.name' IN ('Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'), 200000, 600))
          WHEN 'thinking' THEN coalesce(m.value ->> '$.message.usage.output_tokens_details.thinking_tokens', '0')
            || iif(c.value ->> '$.thinking' <> '', char(10) || char(10) || (c.value ->> '$.thinking'), '')
          WHEN 'image' THEN '[image]'
          WHEN 'tool_result' THEN '← ' || substr(
            CASE json_type(c.value, '$.content')
              WHEN 'array' THEN (
                SELECT group_concat(CASE t.value ->> '$.type' WHEN 'text' THEN t.value ->> '$.text' WHEN 'image' THEN '[image]' END, ' ')
                FROM json_each(c.value, '$.content') AS t
              )
              ELSE coalesce(c.value ->> '$.content', '')
            END, 1, 600)
        END, char(10) || char(10))
        FROM json_each(m.content) AS c
      )
    END AS text
  FROM (
    SELECT key, value, iif(value ->> '$.isSidechain', value ->> '$.agentId', value ->> '$.sessionId') AS session,
      iif(value ->> '$.type' = 'attachment', value -> '$.attachment.origin', value -> '$.origin') AS origin,
      iif(value ->> '$.type' = 'attachment', value -> '$.attachment.prompt', value -> '$.message.content') AS content
    FROM json_each(:payload)
  ) AS m
  WHERE (m.value ->> '$.type' IN ('user', 'assistant') OR m.value ->> '$.subtype' = 'local_command'
      OR m.value ->> '$.attachment.type' = 'queued_command')
    AND m.value -> '$.attachment.forwardedIntent' IS NULL
    AND m.value ->> '$.uuid' IS NOT NULL
    AND m.session IN (SELECT session FROM sessions.transcripts)
)
WHERE text NOT LIKE '<local-command-caveat>%' AND text NOT LIKE '<local-command-stdout>Compacted%' AND text NOT LIKE '<system-reminder>%'
  AND NOT (role = 'notification' AND text LIKE '%report was delivered to you as a message from%')
  AND NOT (role = 'thinking' AND (EXISTS (SELECT 1 FROM sessions.messages AS t WHERE t.uuid = parent AND t.role = 'thinking')
    OR parent IN (SELECT p.value ->> '$.uuid' FROM json_each(:payload) AS p WHERE p.value ->> '$.message.content[0].type' = 'thinking')))
;
UPDATE sessions.subagents SET done = 1
WHERE NOT coalesce(done, 0) AND EXISTS (
  SELECT 1 FROM json_each(:payload) AS l WHERE instr(l.value, '<task-id>' || sessions.subagents.id || '</task-id>') > 0
)
