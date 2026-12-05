SELECT s.ref AS chat, l.ref, l.type, l.label, l.title, l.status, l.tone
FROM workstreams.links s
JOIN workstreams_links l ON l.item = s.item
JOIN core_ref_types t ON t.type = l.type AND t.inherits
WHERE s.ref LIKE 'session:%'
UNION
SELECT s.ref, 'project:' || i.id, 'project', NULL, i.title, NULL, 'accent'
FROM workstreams.links s
JOIN workstreams.items i ON i.id = s.item AND i.list = 'projects'
WHERE s.ref LIKE 'session:%'
