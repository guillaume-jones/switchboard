DELETE FROM sessions.search_files WHERE tool = 'Bash';
UPDATE sessions.search_commands SET parsed_at = NULL WHERE parsed_at IS NOT NULL
