INSERT INTO sessions.folder_checks (path, found, children, checked_at)
VALUES (:payload ->> '$.path', :payload ->> '$.found', :payload ->> '$.children', CAST(unixepoch('subsec') * 1000 AS INTEGER))
ON CONFLICT (path) DO UPDATE SET found = excluded.found, children = excluded.children, checked_at = excluded.checked_at
