INSERT INTO diffs.patches (root, rev, hash, loaded_at, files)
VALUES (:payload ->> '$.root', :payload ->> '$.rev', :payload ->> '$.hash', CAST(unixepoch('subsec') * 1000 AS INTEGER), :payload ->> '$.files')
ON CONFLICT (root, rev) DO UPDATE SET hash = excluded.hash, loaded_at = excluded.loaded_at, files = excluded.files
