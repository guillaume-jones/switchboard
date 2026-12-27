INSERT INTO diffs.images (id, loaded_at, data, type, bytes, width, height)
VALUES (:payload ->> '$.id', CAST(unixepoch('subsec') * 1000 AS INTEGER), :payload ->> '$.data',
  :payload ->> '$.type', :payload ->> '$.bytes', :payload ->> '$.width', :payload ->> '$.height')
ON CONFLICT (id) DO UPDATE SET loaded_at = excluded.loaded_at;
DELETE FROM diffs.images WHERE loaded_at < (unixepoch() - 7 * 86400) * 1000
