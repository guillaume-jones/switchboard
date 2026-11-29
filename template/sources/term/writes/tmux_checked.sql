INSERT INTO term.tmux (id, installed) VALUES (1, :installed)
ON CONFLICT (id) DO UPDATE SET installed = excluded.installed WHERE installed IS NOT excluded.installed
