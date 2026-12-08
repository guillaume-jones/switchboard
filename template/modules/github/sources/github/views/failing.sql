SELECT id, url, repo, number, branch, title, head_sha,
  concat_ws(' and ', iif(ci_failing, 'failing CI', NULL), iif(merge_state = 'DIRTY', 'merge conflicts', NULL)) AS problem
FROM github_prs
WHERE is_open AND NOT draft AND NOT agent_active AND head_sha IS NOT NULL
  AND (ci_failing OR merge_state = 'DIRTY')
  AND coalesce(ci, '') NOT IN ('PENDING', 'EXPECTED')
