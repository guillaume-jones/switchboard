UPDATE sessions.items SET status = :status, updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE id = :session AND status = 'ready' AND message_at = :at AND :status IN ('question', 'failure');
