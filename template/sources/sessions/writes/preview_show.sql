INSERT INTO sessions.preview_state (session, client, active, shown) VALUES (:session, :client, NULL, :shown)
ON CONFLICT (session, client) DO UPDATE SET shown = excluded.shown
