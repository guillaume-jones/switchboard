-- PRs just opened from a chat when neither is linked to a to-do or project yet
SELECT o.title, 'pr:' || o.url AS ref, o.label
FROM github_session_prs o
WHERE NOT EXISTS (SELECT 1 FROM workstreams_refs WHERE ref IN ('session:' || o.session, 'pr:' || o.url))
