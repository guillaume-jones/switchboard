SELECT p.repo, p.folder, p.branch, p.url
FROM workstreams_project_links pl
JOIN github_prs p ON 'pr:' || p.url = pl.ref
WHERE pl.project = :project AND pl.type = 'pr' AND p.is_open
  AND NOT EXISTS (
    SELECT 1 FROM workstreams_project_links ol JOIN github_prs o ON 'pr:' || o.url = ol.ref
    WHERE ol.project = pl.project AND ol.type = 'pr' AND o.is_open AND o.repo = p.repo AND o.base = p.branch
  )
ORDER BY p.repo, p.created_at DESC
