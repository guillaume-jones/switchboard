SELECT DISTINCT coalesce(iif(r.args ->> '$.fork_at' IS NULL, r.args ->> '$.session'), i.id) AS session, r.id AS run_id, r.args ->> '$.cwd' AS cwd,
  r.args ->> '$.model' AS model, r.args ->> '$.backend' AS backend
FROM core_runs AS r
LEFT JOIN sessions.items AS i ON (r.args ->> '$.session' IS NULL OR r.args ->> '$.fork_at' IS NOT NULL) AND i.run_id = r.id AND i.host = 'switchboard'
WHERE r.command = 'sessions.serve' AND r.state IN ('queued', 'running')
  AND coalesce(iif(r.args ->> '$.fork_at' IS NULL, r.args ->> '$.session'), i.id) IS NOT NULL
