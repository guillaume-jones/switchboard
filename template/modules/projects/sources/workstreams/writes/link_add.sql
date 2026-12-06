INSERT INTO workstreams.links (item, ref, kind, label, created_at)
VALUES (:item, :ref, substr(:ref, 1, instr(:ref, ':') - 1), nullif(:label, ''), CAST(unixepoch('subsec') * 1000 AS INTEGER))
ON CONFLICT (item, ref) DO NOTHING;
-- linking a ref absorbs the to-do made for it, keeping this item's title, list and position
UPDATE workstreams.items
SET description = items.description || iif(items.description <> '' AND a.description <> '', char(10, 10), '') || a.description,
  due = coalesce(items.due, a.due), updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM (
  SELECT o.description, o.due FROM workstreams_absorbable v JOIN workstreams.items o ON o.id = v.absorbed
  WHERE v.item = :item AND v.ref = :ref
) AS a
WHERE items.id = :item;
INSERT INTO workstreams.links (item, ref, kind, label, created_at)
SELECT :item, l.ref, l.kind, l.label, l.created_at
FROM workstreams_absorbable v
JOIN workstreams.links l ON l.item = v.absorbed
JOIN workstreams.items t ON t.id = v.item
WHERE v.item = :item AND v.ref = :ref AND NOT (t.list = 'projects' AND l.ref LIKE 'project:%')
ON CONFLICT (item, ref) DO NOTHING;
DELETE FROM workstreams.links WHERE item IN (SELECT v.absorbed FROM workstreams_absorbable v WHERE v.item = :item AND v.ref = :ref);
-- kept as a row, so its id is never given to another to-do
UPDATE workstreams.items SET list = 'merged', done_at = CAST(unixepoch('subsec') * 1000 AS INTEGER), updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE id IN (SELECT v.absorbed FROM workstreams_absorbable v WHERE v.item = :item AND v.ref = :ref)
