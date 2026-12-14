-- One-off: takes drafts another source kept before they moved here.
INSERT INTO ui.drafts (key, text, updated_at)
SELECT value ->> '$.key', value ->> '$.text', CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM json_each(:payload) WHERE true
ON CONFLICT (key) DO NOTHING
