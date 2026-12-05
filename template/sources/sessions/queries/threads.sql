SELECT f.session AS thread, f.uuid AS fork_uuid, m.uuid, m.at, m.role, m.text, m.tokens, m.model, m.tool_id, m.tool_name, m.is_error
FROM sessions.forks AS f
JOIN sessions.messages AS p ON p.uuid = f.uuid
LEFT JOIN sessions.messages AS m ON m.session = f.session AND m.at > p.at
  AND m.at < coalesce((SELECT r.at FROM sessions.rewinds AS r WHERE r.session = f.session), '~') AND m.role IN ('user', 'assistant') AND m.text != ''
WHERE f.parent = :session
ORDER BY f.session, m.at
