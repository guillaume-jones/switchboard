UPDATE sessions.previews SET closed_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE session = :session AND tab = :tab AND closed_at IS NULL;
UPDATE sessions.preview_state SET active = NULL WHERE session = :session AND active = :tab;
DELETE FROM sessions.previews
WHERE session = :session AND closed_at IS NOT NULL AND tab NOT IN (
  SELECT tab FROM sessions.previews WHERE session = :session AND closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT 20
)
