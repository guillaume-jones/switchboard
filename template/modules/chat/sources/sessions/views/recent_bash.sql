-- Bash calls of the last 10 minutes that succeeded, with their output, for automations reacting to what an agent just ran
SELECT r.session, json_extract(substr(c.text, instr(c.text, '{')), '$.command') AS command, r.text AS output, r.at
FROM sessions.messages r
JOIN sessions.messages c ON c.session = r.session AND c.at <= r.at AND c.tool_id = r.tool_id AND c.tool_name = 'Bash'
WHERE r.role = 'user' AND r.tool_id IS NOT NULL AND NOT coalesce(r.is_error, 0)
  AND r.at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 minutes')
