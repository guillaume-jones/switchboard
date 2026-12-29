INSERT INTO ui.removed (grid, id, component, props, x, y, w, h, list_h, removed_at)
SELECT grid, id, component, props, x, y, w, h, list_h, CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM ui.tiles
WHERE grid = :grid AND id = :id
ON CONFLICT (grid, id) DO UPDATE SET component = excluded.component, props = excluded.props, x = excluded.x, y = excluded.y,
  w = excluded.w, h = excluded.h, list_h = excluded.list_h, removed_at = excluded.removed_at;
DELETE FROM ui.tiles WHERE grid = :grid AND id = :id
