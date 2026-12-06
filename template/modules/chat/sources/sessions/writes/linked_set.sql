INSERT INTO sessions.linked (session, refs, titles, rev) VALUES (:session, :refs, :titles, 1)
ON CONFLICT (session) DO UPDATE SET refs = excluded.refs, titles = excluded.titles, rev = rev + 1
