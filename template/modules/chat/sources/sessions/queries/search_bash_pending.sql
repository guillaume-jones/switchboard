SELECT id, session, at, cwd, command FROM sessions.search_commands WHERE parsed_at IS NULL ORDER BY at LIMIT :limit
