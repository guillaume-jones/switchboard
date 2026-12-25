-- Drawings under way whose chat was archived since they started: whiteboard.stop ends them.
SELECT c.run_id FROM whiteboard_active c JOIN core_runs r ON r.id = c.run_id JOIN sessions_archived a ON a.session = c.session
WHERE a.hidden_at >= unixepoch(r.created, 'utc') * 1000
