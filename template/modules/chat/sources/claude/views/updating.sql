SELECT u.version, u.started_at
FROM claude.updates AS u
JOIN core_runs AS r ON r.id = u.run_id
WHERE r.state = 'running'
