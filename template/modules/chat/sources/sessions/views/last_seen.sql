SELECT s.session, s.seen_at
FROM sessions.seen s
WHERE s.session NOT IN (SELECT h.session FROM sessions.hidden h)
ORDER BY s.seen_at DESC
LIMIT 1
