SELECT i.cwd, max(i.updated) AS used
FROM sessions_items i
WHERE i.origin = 'me' AND i.cwd <> ''
  AND i.cwd || '/' NOT LIKE '%/tmp/%' AND i.cwd || '/' NOT LIKE '%/.claude/%'
  AND i.cwd || '/' NOT LIKE '%worktrees/%'
  AND i.cwd NOT LIKE '/private/var/%' AND i.cwd NOT LIKE '/var/%'
GROUP BY 1
ORDER BY used DESC
LIMIT :limit
