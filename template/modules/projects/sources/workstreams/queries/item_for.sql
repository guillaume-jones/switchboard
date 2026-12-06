-- The item most recently linked to one of refs, open to-dos first
SELECT i.id, i.title, i.list
FROM workstreams.links l
JOIN workstreams.items i ON i.id = l.item
WHERE l.ref IN (SELECT value FROM json_each(:refs)) AND i.list <> 'merged'
ORDER BY i.done_at IS NOT NULL, i.list = 'projects', l.created_at DESC
LIMIT 1
