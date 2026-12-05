INSERT INTO sessions.previews (session, tab, opened_at, closed_at)
VALUES (:session, :tab, CAST(unixepoch('subsec') * 1000 AS INTEGER), NULL)
ON CONFLICT (session, tab) DO UPDATE SET
  opened_at = CASE WHEN closed_at IS NULL THEN opened_at ELSE excluded.opened_at END,
  closed_at = NULL;
INSERT INTO sessions.preview_state (session, client, active, shown) VALUES (:session, :client, :tab, 1)
ON CONFLICT (session, client) DO UPDATE SET active = excluded.active, shown = 1
