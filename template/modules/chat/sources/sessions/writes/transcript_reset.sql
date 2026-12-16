DELETE FROM sessions.messages WHERE session IN (
  SELECT id FROM sessions.subagents WHERE session = :session OR session IN (SELECT session FROM sessions.forks WHERE parent = :session));
DELETE FROM sessions.transcripts WHERE session IN (
  SELECT id FROM sessions.subagents WHERE session = :session OR session IN (SELECT session FROM sessions.forks WHERE parent = :session));
DELETE FROM sessions.subagents WHERE session = :session OR session IN (SELECT session FROM sessions.forks WHERE parent = :session);
DELETE FROM sessions.messages WHERE session = :session OR session IN (SELECT session FROM sessions.forks WHERE parent = :session);
DELETE FROM sessions.transcripts WHERE session = :session OR session IN (SELECT session FROM sessions.forks WHERE parent = :session)
