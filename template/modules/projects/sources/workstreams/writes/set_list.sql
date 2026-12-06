UPDATE workstreams.items
SET list = :list, position = (SELECT coalesce(min(position), 0) - 1 FROM workstreams.items WHERE list = :list), updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE id = :id AND list NOT IN (:list, 'merged')
