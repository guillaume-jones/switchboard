-- Back where it was, or below every other tile if something has taken its place.
INSERT INTO ui.tiles (grid, id, component, props, x, y, w, h, list_h)
SELECT r.grid, r.id, r.component, r.props, r.x,
  CASE
    WHEN EXISTS (
      SELECT 1 FROM ui.tiles t
      WHERE t.grid = r.grid AND t.x < r.x + r.w AND r.x < t.x + t.w AND t.y < r.y + r.h AND r.y < t.y + t.h
    ) THEN (SELECT max(t.y + t.h) FROM ui.tiles t WHERE t.grid = r.grid)
    ELSE r.y
  END,
  r.w, r.h, r.list_h
FROM ui_removed r
WHERE r.grid = :grid AND r.id = :id
ON CONFLICT (grid, id) DO NOTHING
