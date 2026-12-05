DELETE FROM sessions.model_efforts;
INSERT INTO sessions.model_efforts (model, effort)
SELECT value ->> '$.model', value ->> '$.effort' FROM json_each(:payload)
