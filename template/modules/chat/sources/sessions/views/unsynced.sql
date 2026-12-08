-- Sessions Claude Code started outside Switchboard (`claude --bg`) that sessions.agents doesn't know yet: syncing at once
-- marks them background, so they can be stopped before the minutely poll.
SELECT i.id FROM sessions.items i
WHERE i.entrypoint = 'sdk-cli' AND i.run_id IS NULL AND i.host IS NULL
  AND NOT EXISTS (SELECT 1 FROM sessions.agents a WHERE a.session = i.id)
