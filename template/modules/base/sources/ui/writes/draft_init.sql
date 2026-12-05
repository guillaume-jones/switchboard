INSERT INTO ui.drafts (key, text, updated_at)
SELECT :key, :text, CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE :text <> ''
ON CONFLICT (key) DO NOTHING
