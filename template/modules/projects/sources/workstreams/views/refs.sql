-- Every link with its item, without ref details, for automations following refs of one type
SELECT l.item, l.ref, l.label, l.created_at, i.title AS item_title, i.list AS item_list, i.done_at IS NOT NULL AS item_done
FROM workstreams.links l
JOIN workstreams.items i ON i.id = l.item
