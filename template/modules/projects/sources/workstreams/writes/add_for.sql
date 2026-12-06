-- a new to-do on top of list, made for ref and linked to it, unless an item already links ref
INSERT INTO workstreams.items (list, title, made_for, is_new, position, created_at, updated_at)
SELECT :list, :title, :ref, 1, (SELECT coalesce(min(position), 0) - 1 FROM workstreams.items WHERE list = :list), CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE NOT EXISTS (SELECT 1 FROM workstreams.links WHERE ref = :ref);
INSERT INTO workstreams.links (item, ref, kind, label, created_at)
SELECT i.id, :ref, substr(:ref, 1, instr(:ref, ':') - 1), nullif(:label, ''), CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM workstreams.items i
WHERE i.id = (SELECT max(id) FROM workstreams.items) AND i.made_for = :ref
  AND NOT EXISTS (SELECT 1 FROM workstreams.links l WHERE l.item = i.id)
