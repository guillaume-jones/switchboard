-- Chats linked to open items, with the item's list
SELECT l.ref, i.list
FROM workstreams.links l
JOIN workstreams.items i ON i.id = l.item
WHERE l.ref LIKE 'session:%' AND i.done_at IS NULL
