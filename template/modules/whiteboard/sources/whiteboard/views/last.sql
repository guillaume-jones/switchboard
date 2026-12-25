-- How the last drawing for each chat ended
SELECT args ->> '$.session' AS session, state, summary, max(created) AS created FROM core_runs
WHERE command = 'whiteboard.start' AND state NOT IN ('queued', 'running') GROUP BY args ->> '$.session'
