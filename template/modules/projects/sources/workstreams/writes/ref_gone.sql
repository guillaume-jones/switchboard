-- an external ref deleted: it takes the open to-dos made for it, unless they have notes, chats or another ref of its type, and its links
DELETE FROM workstreams.items
WHERE made_for = :ref AND list IN ('default', 'later', 'blocked') AND done_at IS NULL AND trim(description) = ''
  AND NOT EXISTS (
    SELECT 1 FROM workstreams.links l
    WHERE l.item = items.id AND (l.ref LIKE 'session:%' OR (l.ref <> :ref AND l.ref LIKE substr(:ref, 1, instr(:ref, ':')) || '%'))
  );
DELETE FROM workstreams.links WHERE ref = :ref OR item NOT IN (SELECT id FROM workstreams.items)
