-- Each chat's linked to-dos and projects, where they differ from what chat mirrors for search (sessions_linked)
WITH wanted AS (
  SELECT substr(l.ref, 9) AS session,
    json_group_array(iif(i.list = 'projects', 'project:', 'todo:') || i.id ORDER BY i.id) AS refs,
    json_group_array(i.title ORDER BY i.id) AS titles
  FROM workstreams.links l
  JOIN workstreams.items i ON i.id = l.item
  WHERE l.ref LIKE 'session:%'
  GROUP BY l.ref
)
SELECT w.session, w.refs, w.titles, coalesce(m.rev, 0) AS rev
FROM wanted w
LEFT JOIN sessions_linked m ON m.session = w.session
WHERE m.refs IS NOT w.refs OR m.titles IS NOT w.titles
UNION ALL
SELECT m.session, '[]', '[]', m.rev
FROM sessions_linked m
WHERE m.refs <> '[]' AND m.session NOT IN (SELECT session FROM wanted)
