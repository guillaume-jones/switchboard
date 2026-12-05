SELECT iif(list = 'projects', 'project:', 'todo:') || id AS ref, title, iif(done_at IS NULL, NULL, 'done') AS status,
  CASE WHEN done_at IS NOT NULL THEN 'muted' WHEN list = 'projects' THEN 'accent' END AS tone
FROM workstreams.items
