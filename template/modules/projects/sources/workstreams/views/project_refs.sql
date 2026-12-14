-- Every ref a project or one of its items links, without ref details, so it re-runs only when links or items change
SELECT p.id AS project, l.ref, substr(l.ref, 1, instr(l.ref, ':') - 1) AS type, l.item, min(l.created_at) AS created_at
FROM workstreams.items p
JOIN workstreams.links l ON l.item = p.id
  OR l.item IN (SELECT m.item FROM workstreams.links m WHERE m.ref = 'project:' || p.id)
WHERE p.list = 'projects' AND l.ref NOT LIKE 'project:%'
GROUP BY p.id, l.ref
