-- Open to-dos made for a PR that has since merged or closed
SELECT i.id, p.closed_at
FROM workstreams_items i
JOIN github_prs p ON 'pr:' || p.url = i.made_for
WHERE NOT i.done AND NOT p.is_open
