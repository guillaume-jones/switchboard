INSERT INTO config.entries (key, value, updated_at) VALUES (:key, :value, CAST(unixepoch('subsec') * 1000 AS INTEGER))
ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
