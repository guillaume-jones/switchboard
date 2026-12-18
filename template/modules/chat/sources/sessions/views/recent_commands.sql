-- Bash calls of the last 10 minutes by a chat or its subagents, without their output, for automations reacting to what an agent just ran
SELECT session, command, cwd, at
FROM sessions.search_commands
WHERE at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 minutes')
