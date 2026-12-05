SELECT s.ref AS chat, l.ref, l.kind, l.label, l.title, l.status
FROM workstreams.links s
JOIN workstreams_links l ON l.item = s.item AND (l.kind = 'project' OR (l.kind = 'pr' AND l.item_list <> 'projects'))
WHERE s.kind = 'session'
UNION
SELECT s.ref, 'workstreams:' || i.id, 'project', NULL, i.title, NULL
FROM workstreams.links s
JOIN workstreams.items i ON i.id = s.item AND i.list = 'projects'
WHERE s.kind = 'session'
