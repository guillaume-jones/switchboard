UPDATE sessions.forks SET opened_at = coalesce(opened_at, CAST(unixepoch('subsec') * 1000 AS INTEGER)) WHERE session = :session
