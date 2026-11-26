INSERT INTO docs.trees (path, entries, links, truncated, error, read_at)
VALUES (:payload ->> '$.path', :payload ->> '$.entries', coalesce(:payload ->> '$.links', '[]'), :payload ->> '$.truncated', :payload ->> '$.error', CAST(unixepoch('subsec') * 1000 AS INTEGER))
ON CONFLICT (path) DO UPDATE SET entries = excluded.entries, links = excluded.links, truncated = excluded.truncated, error = excluded.error, read_at = excluded.read_at
