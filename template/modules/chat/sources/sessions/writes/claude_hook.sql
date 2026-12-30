INSERT INTO sessions.items (id, agent, title, status, cwd, run_id, raw, created_at, updated_at, host, entrypoint, last_message, last_prompt, decision, origin, backend, message_at)
SELECT
  :payload ->> '$.session_id',
  'claude',
  coalesce(:payload ->> '$.title', iif(:host IS 'switchboard', NULL, substr((
        WITH RECURSIVE sent(head, rest, at) AS (
          SELECT '', :payload ->> '$.prompt', instr(:payload ->> '$.prompt', char(10, 10) || '<system-reminder>Sent at ')
          UNION ALL
          SELECT head || substr(rest, 1, at - 1 + iif(skip.value = 53, 0, 27)), substr(rest, at + skip.value),
            instr(substr(rest, at + skip.value), char(10, 10) || '<system-reminder>Sent at ')
          FROM sent, json_each(json_array(iif(substr(rest, at + 27, 26) GLOB '[0-9][0-9]:[0-9][0-9]:[0-9][0-9]</system-reminder>'
            AND substr(rest, at + 53, 1) IN ('', char(10)), 53, 27))) AS skip
          WHERE at > 0
        )
        SELECT head || rest FROM sent WHERE at = 0
      ), 1, 200))),
  'ready',
  :payload ->> '$.cwd',
  :run_id,
  :payload,
  CAST(unixepoch('subsec') * 1000 AS INTEGER),
  CAST(unixepoch('subsec') * 1000 AS INTEGER),
  nullif(:host, ''),
  nullif(:entrypoint, ''),
  iif(:payload ->> '$.hook_event_name' = 'Stop', :payload ->> '$.last_assistant_message', NULL),
  iif(:payload ->> '$.hook_event_name' = 'UserPromptSubmit', (
        WITH RECURSIVE sent(head, rest, at) AS (
          SELECT '', :payload ->> '$.prompt', instr(:payload ->> '$.prompt', char(10, 10) || '<system-reminder>Sent at ')
          UNION ALL
          SELECT head || substr(rest, 1, at - 1 + iif(skip.value = 53, 0, 27)), substr(rest, at + skip.value),
            instr(substr(rest, at + skip.value), char(10, 10) || '<system-reminder>Sent at ')
          FROM sent, json_each(json_array(iif(substr(rest, at + 27, 26) GLOB '[0-9][0-9]:[0-9][0-9]:[0-9][0-9]</system-reminder>'
            AND substr(rest, at + 53, 1) IN ('', char(10)), 53, 27))) AS skip
          WHERE at > 0
        )
        SELECT head || rest FROM sent WHERE at = 0
      ), NULL),
  iif(:payload ->> '$.hook_event_name' = 'PermissionRequest', json_object(
    'tool_name', :payload ->> '$.tool_name',
    'tool_input', json(:payload -> '$.tool_input'),
    'at', CAST(unixepoch('subsec') * 1000 AS INTEGER)
  ), NULL),
  coalesce(:payload ->> '$.origin', iif(:host IS 'switchboard', NULL, iif(:entrypoint = 'sdk-cli', 'agent', 'me'))),
  nullif(:backend, ''),
  iif(:payload ->> '$.hook_event_name' IN ('UserPromptSubmit', 'Stop'), coalesce(:payload ->> '$.at', CAST(unixepoch('subsec') * 1000 AS INTEGER)), NULL)
WHERE (:payload ->> '$.hook_event_name' NOT IN ('SessionStart', 'SessionEnd')
  OR :host IS 'switchboard'
  OR EXISTS (SELECT 1 FROM sessions.items WHERE id = :payload ->> '$.session_id'))
  AND coalesce(:payload ->> '$.at' >= (SELECT message_at FROM sessions.items WHERE id = :payload ->> '$.session_id'), 1)
ON CONFLICT (id) DO UPDATE SET
  title = iif(:payload ->> '$.title' IS NULL, coalesce(title, excluded.title), excluded.title),
  cwd = excluded.cwd,
  run_id = coalesce(excluded.run_id, run_id),
  raw = excluded.raw,
  updated_at = iif(:payload ->> '$.hook_event_name' = 'SessionEnd', updated_at, excluded.updated_at),
  host = coalesce(excluded.host, host),
  entrypoint = coalesce(entrypoint, excluded.entrypoint),
  origin = coalesce(origin, excluded.origin),
  backend = excluded.backend,
  message_at = coalesce(excluded.message_at, message_at),
  last_message = coalesce(excluded.last_message, last_message),
  last_prompt = coalesce(excluded.last_prompt, last_prompt),
  decision = coalesce(excluded.decision, decision),
  answer = iif(excluded.decision IS NULL, answer, NULL);

UPDATE sessions.items SET
  status = new.status,
  decision = iif(new.status IN ('needs_permission', 'needs_input'), decision, NULL),
  answer = iif(new.status IN ('needs_permission', 'needs_input'), answer, NULL)
FROM (
  SELECT CASE :payload ->> '$.hook_event_name'
    WHEN 'SessionStart' THEN iif(:payload ->> '$.source' = 'compact', NULL, 'ready')
    WHEN 'UserPromptSubmit' THEN 'working'
    WHEN 'PreToolUse' THEN iif(:payload ->> '$.tool_name' IN ('AskUserQuestion', 'ExitPlanMode'), 'needs_input', 'working')
    WHEN 'PermissionRequest' THEN iif(:payload ->> '$.tool_name' IN ('AskUserQuestion', 'ExitPlanMode'), 'needs_input', 'needs_permission')
    WHEN 'PostToolUse' THEN 'working'
    WHEN 'PostToolUseFailure' THEN 'working'
    WHEN 'Notification' THEN CASE :payload ->> '$.notification_type'
      WHEN 'permission_prompt' THEN 'needs_permission'
      WHEN 'elicitation_dialog' THEN 'needs_input'
      WHEN 'elicitation_url_dialog' THEN 'needs_input'
      WHEN 'agent_needs_input' THEN 'needs_input'
    END
    WHEN 'Stop' THEN iif(:payload ->> '$.tasks' > 0, 'waiting', coalesce(:payload ->> '$.outcome', 'ready'))
    WHEN 'StopFailure' THEN 'errored'
    WHEN 'SessionEnd' THEN 'ended'
  END AS status
) AS new
WHERE id = :payload ->> '$.session_id' AND new.status IS NOT NULL AND coalesce(:payload ->> '$.at' >= message_at, 1)
  AND NOT coalesce(:payload ->> '$.asking', 0);

INSERT INTO sessions.unmatched (session, prompt, in_flight, at)
SELECT :payload ->> '$.session_id', coalesce(:payload ->> '$.prompt', ''), json_group_array(f.prompt), CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM sessions.in_flight AS f
WHERE f.session = :payload ->> '$.session_id' AND :payload ->> '$.hook_event_name' = 'UserPromptSubmit' AND f.prompt IS NOT NULL
HAVING count(*) > 0 AND NOT max(coalesce(instr(:payload ->> '$.prompt', f.prompt), 0) > 0);

DELETE FROM sessions.in_flight
WHERE session = :payload ->> '$.session_id' AND (
  (:payload ->> '$.hook_event_name' = 'UserPromptSubmit' AND instr(:payload ->> '$.prompt', prompt) > 0)
  OR (:payload ->> '$.hook_event_name' IN ('Stop', 'StopFailure', 'SessionEnd') AND sent_at IS NOT NULL)
);

DELETE FROM sessions.folders
WHERE session = :payload ->> '$.session_id' AND cwd = :payload ->> '$.cwd';

INSERT OR IGNORE INTO sessions.hidden (session, hidden_at)
SELECT id, created_at FROM sessions.items
WHERE id = :payload ->> '$.session_id' AND created_at = updated_at
  AND (origin IS 'automation' OR (run_id IS NULL AND coalesce(host, '') NOT IN ('switchboard', 'dev.switchboard.app')));

UPDATE sessions.watches SET armed_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE session = :payload ->> '$.session_id' AND :payload ->> '$.hook_event_name' = 'UserPromptSubmit';

INSERT OR IGNORE INTO sessions.watches (session, armed_at)
SELECT id, created_at FROM sessions.items
WHERE id = :payload ->> '$.session_id' AND origin IS 'me' AND host IN ('switchboard', 'dev.switchboard.app') AND created_at = updated_at;

UPDATE sessions.subagents SET
  status = iif(:payload ->> '$.tool_name' IN ('AskUserQuestion', 'ExitPlanMode'), 'needs_input', 'needs_permission'),
  status_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE id = :payload ->> '$.agent_id' AND :payload ->> '$.hook_event_name' = 'PermissionRequest';

-- Subagents that ended with their process never report it. Newer ones may have started since, as this can be written late.
UPDATE sessions.subagents SET done = 1
WHERE session = :payload ->> '$.session_id' AND NOT coalesce(done, 0) AND :payload ->> '$.hook_event_name' = 'Stop'
  AND :payload ->> '$.tasks' = 0 AND updated_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 minute');

INSERT INTO sessions.permission_modes (session, mode)
SELECT :payload ->> '$.session_id', :payload ->> '$.permission_mode'
WHERE :payload ->> '$.permission_mode' IS NOT NULL AND :payload ->> '$.agent_id' IS NULL
ON CONFLICT (session) DO UPDATE SET mode = excluded.mode WHERE mode <> excluded.mode
