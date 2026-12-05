-- Chats started about a project or to-do, to link them to it.
SELECT CAST(substr(c.ref, instr(c.ref, ':') + 1) AS INTEGER) AS item, 'session:' || c.session AS ref
FROM sessions_contexts c
WHERE c.ref LIKE 'project:%' OR c.ref LIKE 'todo:%'
