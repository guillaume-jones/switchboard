INSERT INTO sessions.drafts AS d (key, text, updated_at)
VALUES (:key, :text, CAST(unixepoch('subsec') * 1000 AS INTEGER))
ON CONFLICT (key) DO UPDATE SET
  text = iif(rtrim(d.text) = '', '', rtrim(d.text) || ' ') || excluded.text,
  updated_at = excluded.updated_at
