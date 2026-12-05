SELECT l.item, l.ref, substr(l.ref, 1, instr(l.ref, ':') - 1) AS type, l.label,
  coalesce(d.title, l.label, substr(l.ref, instr(l.ref, ':') + 1)) AS title, d.status, d.tone, pj.folder AS project_folder,
  i.title AS item_title, i.list AS item_list, i.done_at IS NOT NULL AS item_done, l.created_at
FROM workstreams.links l
JOIN workstreams.items i ON i.id = l.item
LEFT JOIN core_ref_details d ON d.ref = l.ref
LEFT JOIN workstreams.items pj ON l.ref = 'project:' || pj.id
ORDER BY l.created_at
