-- The chats being drawn for
SELECT id AS run_id, args ->> '$.session' AS session FROM core_runs WHERE command = 'whiteboard.start' AND state IN ('queued', 'running')
