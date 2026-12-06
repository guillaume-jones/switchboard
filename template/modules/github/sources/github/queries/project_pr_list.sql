SELECT p.id, p.url, p.repo, p.number, p.title, p.ci, p.ci_failing, p.merge_state, p.auto_merge, p.queued, p.new_comments, p.folder,
  p.branch, p.status, p.is_open, p.created_at, p.posted_at, p.posts
FROM workstreams_project_links pl
JOIN github_prs p ON 'pr:' || p.url = pl.ref
WHERE pl.project = :project AND pl.type = 'pr'
ORDER BY p.is_open DESC, coalesce(p.closed_at, p.created_at) DESC
