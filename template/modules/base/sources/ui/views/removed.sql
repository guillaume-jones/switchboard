-- Tiles a grid could have back: those taken off it, and defaults it lacks.
SELECT r.grid, r.id, r.component, r.props, r.x, r.y, r.w, r.h, r.list_h, r.removed_at
FROM ui.removed r
WHERE NOT EXISTS (SELECT 1 FROM ui.tiles t WHERE t.grid = r.grid AND t.id = r.id)
UNION ALL
SELECT d.grid, d.id, d.component, d.props, d.x, d.y, d.w, d.h, NULL, NULL
FROM ui.defaults d
WHERE NOT EXISTS (SELECT 1 FROM ui.tiles t WHERE t.grid = d.grid AND t.id = d.id)
  AND NOT EXISTS (SELECT 1 FROM ui.removed r WHERE r.grid = d.grid AND r.id = d.id)
