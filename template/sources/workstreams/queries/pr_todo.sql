SELECT l.item AS id
FROM workstreams.links l
JOIN workstreams.items i ON i.id = l.item
WHERE l.kind = 'pr' AND l.ref IN (SELECT value FROM json_each(:refs)) AND i.list <> 'merged'
ORDER BY i.done_at IS NOT NULL, i.list = 'projects', l.created_at DESC
LIMIT 1
