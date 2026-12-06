-- Open to-dos an automation made for a ref, and the other open items linking that ref, which absorb them
SELECT DISTINCT l.item, a.made_for AS ref, a.id AS absorbed
FROM workstreams.items a
JOIN workstreams.links l ON l.ref = a.made_for AND l.item <> a.id
JOIN workstreams.items t ON t.id = l.item
WHERE a.done_at IS NULL AND a.list IN ('default', 'later', 'blocked')
  AND t.done_at IS NULL AND t.list IN ('default', 'later', 'blocked', 'projects')
