-- The chats whose agent was told how to speak (files/say.swift)
SELECT DISTINCT args ->> '$.session' AS session FROM core_runs
WHERE command = 'sessions.send' AND state = 'success' AND args ->> '$.text' LIKE '%/sources/whiteboard/files/say "%'
