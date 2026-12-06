-- The order ctrl-tab steps through: dashboards, open projects' boards, a new chat, recent chats, then terminals. A NULL id
-- is the client's chat board.
SELECT b.id, b.title, b.component, b.props, row_number() OVER (ORDER BY b.position) AS seq
FROM ui_boards b
WHERE b.component NOT IN ('chat/Transcript', 'projects/Project', 'term/Terminal')
UNION ALL
SELECT b.id, b.title, b.component, b.props, 500000 + row_number() OVER (ORDER BY p.position)
FROM ui_boards b
JOIN workstreams_items p ON p.id = b.props ->> '$.project' AND p.list = 'projects' AND NOT p.done
WHERE b.component = 'projects/Project'
UNION ALL
SELECT NULL, 'Chat', 'chat/Transcript', json_object('session', NULL), 1000000
UNION ALL
SELECT NULL, 'Chat', 'chat/Transcript', json_object('session', s.id), 1000000 + row_number() OVER (ORDER BY s.message_at DESC)
FROM (SELECT id, message_at FROM sessions_items WHERE hidden = 0 AND NOT empty ORDER BY created DESC LIMIT 50) AS s
UNION ALL
SELECT b.id, b.title, b.component, b.props, 2000000 + row_number() OVER (ORDER BY b.position)
FROM ui_boards b
JOIN term_items t ON t.name = b.props ->> '$.name'
WHERE b.component = 'term/Terminal'
