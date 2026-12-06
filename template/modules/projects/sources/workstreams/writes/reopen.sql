UPDATE workstreams.items
SET done_at = NULL, is_new = 1, list = :list, position = (SELECT coalesce(min(position), 0) - 1 FROM workstreams.items WHERE list = :list),
  updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE id = :id AND done_at IS NOT NULL AND list <> 'merged'
