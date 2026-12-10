-- Chats started about a project or to-do, or about the one ref a to-do is made for, to link them to it; a project only
-- when none of the chat's to-dos is already in it
WITH made AS (
  SELECT c.session, min(i.id) AS item
  FROM sessions_contexts c
  JOIN workstreams_items i ON i.made_for = c.ref
  GROUP BY c.session
  HAVING count(*) = 1
), wanted AS (
  SELECT c.session, CAST(substr(c.ref, instr(c.ref, ':') + 1) AS INTEGER) AS item
  FROM sessions_contexts c
  WHERE c.ref LIKE 'project:%' OR c.ref LIKE 'todo:%'
  UNION
  SELECT session, item FROM made
)
SELECT w.item, 'session:' || w.session AS ref
FROM wanted w
WHERE NOT EXISTS (
  SELECT 1 FROM wanted o JOIN workstreams_refs l ON l.item = o.item AND l.ref = 'project:' || w.item WHERE o.session = w.session
)
