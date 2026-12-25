-- The drawing helper being compiled
SELECT id AS run_id FROM core_runs WHERE command = 'whiteboard.prepare' AND state IN ('queued', 'running')
