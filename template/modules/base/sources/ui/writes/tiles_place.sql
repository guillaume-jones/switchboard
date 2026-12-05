INSERT INTO ui.tiles (grid, id, component, props, x, y, w, h)
SELECT :grid, t.value ->> '$.id', t.value ->> '$.component', coalesce(t.value ->> '$.props', '{}'), t.value ->> '$.x', t.value ->> '$.y',
  t.value ->> '$.w', t.value ->> '$.h'
FROM json_each(:tiles) t
WHERE NOT EXISTS (SELECT 1 FROM ui.defaults d WHERE d.grid = :grid AND d.id = t.value ->> '$.id')
ON CONFLICT (grid, id) DO NOTHING;
INSERT INTO ui.defaults (grid, id, component, props, x, y, w, h)
SELECT :grid, t.value ->> '$.id', t.value ->> '$.component', coalesce(t.value ->> '$.props', '{}'), t.value ->> '$.x', t.value ->> '$.y',
  t.value ->> '$.w', t.value ->> '$.h'
FROM json_each(:tiles) t
WHERE true
ON CONFLICT (grid, id) DO UPDATE SET component = excluded.component, props = excluded.props, x = excluded.x, y = excluded.y,
  w = excluded.w, h = excluded.h
