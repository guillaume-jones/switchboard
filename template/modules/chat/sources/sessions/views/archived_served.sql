-- Held sessions archived since their run started, once per archiving: sessions.release lets them exit once done.
SELECT s.run_id, a.hidden_at FROM sessions_served s JOIN core_runs r ON r.id = s.run_id JOIN sessions_archived a ON a.session = s.session
WHERE a.hidden_at >= unixepoch(r.created, 'utc') * 1000
