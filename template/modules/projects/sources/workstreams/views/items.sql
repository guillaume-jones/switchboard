SELECT id, list, title, description, due, position, done_at IS NOT NULL AS done, done_at, created_at, updated_at, folder, scratch, is_new,
  made_for
FROM workstreams.items
