SELECT 'pr:' || url AS ref, title, status,
  CASE status WHEN 'commented' THEN 'info' WHEN 'needs_action' THEN 'warn' WHEN 'ready' THEN 'good' WHEN 'awaiting_review' THEN 'accent' WHEN 'opened' THEN 'accent' WHEN 'draft' THEN 'faint'
    ELSE 'muted' END AS tone, updated_at AS updated
FROM github_prs
