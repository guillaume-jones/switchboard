-- Folders a session and its subagents worked in, and the files they changed (wrote).
SELECT cwd AS path, 0 AS wrote, min(at) AS first_at, max(at) AS last_at
FROM sessions.search_commands WHERE session = :session AND cwd <> '' GROUP BY cwd
UNION ALL
SELECT path, 1, at, at FROM sessions.search_files WHERE session = :session
UNION ALL
SELECT cwd, 0, started_at, updated_at FROM sessions.subagents WHERE session = :session AND cwd <> ''
UNION ALL
SELECT cwd, 0, strftime('%Y-%m-%dT%H:%M:%fZ', created_at / 1000.0, 'unixepoch'), strftime('%Y-%m-%dT%H:%M:%fZ', created_at / 1000.0, 'unixepoch')
FROM sessions.items WHERE id = :session AND cwd <> ''
