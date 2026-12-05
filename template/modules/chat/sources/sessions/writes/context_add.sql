INSERT INTO sessions.contexts (session, ref)
SELECT :session, value FROM json_each(:refs) WHERE true
ON CONFLICT (session, ref) DO NOTHING
