INSERT INTO sessions.folder_checks (path, found, checked_at)
VALUES (:payload ->> '$.path', :payload ->> '$.found', CAST(unixepoch('subsec') * 1000 AS INTEGER))
ON CONFLICT (path) DO UPDATE SET found = excluded.found, checked_at = excluded.checked_at
