INSERT INTO claude.login (id, logged_in, checked_at)
VALUES (1, :logged_in, CAST(unixepoch('subsec') * 1000 AS INTEGER))
ON CONFLICT (id) DO UPDATE SET logged_in = excluded.logged_in, checked_at = excluded.checked_at
