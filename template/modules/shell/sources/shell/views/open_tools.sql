-- What modules have open for a chat, going by their running `start` commands
SELECT args ->> '$.session' AS session, substr(command, 1, instr(command, '.') - 1) AS name
FROM core_runs
WHERE command LIKE '%.start' AND state = 'running' AND args ->> '$.session' IS NOT NULL
