DELETE FROM sessions.commands WHERE cwd = :cwd;

INSERT INTO sessions.commands (cwd, name, skill)
SELECT :cwd, c.value, c.value IN (SELECT value FROM json_each(:payload, '$.skills'))
FROM json_each(:payload, '$.commands') c
