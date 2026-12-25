INSERT INTO ui.ref_clicks (ref, clicked_at) VALUES (:ref, CAST(unixepoch('subsec') * 1000 AS INTEGER))
ON CONFLICT (ref) DO UPDATE SET clicked_at = excluded.clicked_at
