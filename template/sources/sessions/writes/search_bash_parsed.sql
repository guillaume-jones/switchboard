INSERT OR IGNORE INTO sessions.search_files (session, path, tool, at)
SELECT value ->> '$.session', value ->> '$.path', 'Bash', value ->> '$.at' FROM json_each(:payload, '$.files');
UPDATE sessions.search_commands SET parsed_at = unixepoch('subsec') * 1000
WHERE id IN (SELECT value FROM json_each(:payload, '$.parsed'))
