DELETE FROM sessions.panels WHERE session = :payload ->> '$.session' AND :payload ->> '$.html' = '';
INSERT INTO sessions.panels (session, html, data)
SELECT :payload ->> '$.session', :payload ->> '$.html', :payload ->> '$.data' WHERE :payload ->> '$.html' <> ''
ON CONFLICT (session) DO UPDATE SET html = excluded.html, data = excluded.data
