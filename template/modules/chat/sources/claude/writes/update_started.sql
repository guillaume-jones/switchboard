INSERT INTO claude.updates (run_id, version, started_at)
VALUES (:run_id, :version, CAST(unixepoch('subsec') * 1000 AS INTEGER))
ON CONFLICT (run_id) DO UPDATE SET version = excluded.version, started_at = excluded.started_at
