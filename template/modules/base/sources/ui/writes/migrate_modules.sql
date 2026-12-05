UPDATE ui.boards SET component = coalesce(:payload ->> ('$."' || component || '"'), component);
UPDATE ui.tiles SET component = coalesce(:payload ->> ('$."' || component || '"'), component);
UPDATE ui.history SET props = json_object('session', nullif(session, '')) WHERE session IS NOT NULL AND props IS NULL;
INSERT INTO ui.defaults (grid, id, component, props, x, y, w, h)
SELECT DISTINCT t.grid, d.column1, '', '{}', 0, 0, 1, 1
FROM ui.tiles t, (VALUES ('todo', 0), ('prs', 0), ('files', 1), ('links', 1)) AS d
WHERE (t.grid = 'main' AND d.column2 = 0) OR t.grid LIKE 'project:%'
ON CONFLICT (grid, id) DO NOTHING
