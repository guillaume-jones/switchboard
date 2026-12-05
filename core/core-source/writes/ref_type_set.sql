INSERT INTO core.ref_types (type, module, renderer, label, pattern, view, grouped, sort, inherits)
VALUES (:type, :module, :renderer, :label, :pattern, :view, :grouped, :sort, :inherits)
ON CONFLICT (type) DO UPDATE SET module = excluded.module, renderer = excluded.renderer, label = excluded.label,
  pattern = excluded.pattern, view = excluded.view, grouped = excluded.grouped, sort = excluded.sort,
  inherits = excluded.inherits
