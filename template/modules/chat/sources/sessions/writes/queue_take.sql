INSERT INTO sessions.in_flight (run_id, session, text, files, interject, started_at)
SELECT :run_id, session, text, files, interject, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM sessions.queue
WHERE session = :session AND queued_at = :queued_at AND error IS NULL;
DELETE FROM sessions.queue WHERE session = :session AND queued_at = :queued_at AND error IS NULL
