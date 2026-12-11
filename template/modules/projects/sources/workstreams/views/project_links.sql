SELECT p.id AS project, l.ref, l.type, l.label, l.title, l.status, l.tone, l.item, l.item_title, l.item = p.id AS own,
  l.ref IN (SELECT t.made_for FROM workstreams.items t JOIN workstreams.links m ON m.item = t.id WHERE m.ref = 'project:' || p.id) AS tracked,
  min(l.created_at) AS created_at
FROM workstreams.items p
JOIN workstreams_links l ON l.item = p.id
  OR l.item IN (SELECT m.item FROM workstreams.links m WHERE m.ref = 'project:' || p.id)
WHERE p.list = 'projects' AND l.type <> 'project'
GROUP BY p.id, l.ref
