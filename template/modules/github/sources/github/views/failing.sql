WITH failing AS (
  SELECT id, url, repo, number, branch, title, head_sha,
    concat_ws(' and ', iif(ci_failing, 'failing CI', NULL), iif(merge_state = 'DIRTY', 'merge conflicts', NULL)) AS problem
  FROM github_prs
  WHERE is_open AND NOT draft AND NOT agent_active AND head_sha IS NOT NULL
    AND (ci_failing OR merge_state = 'DIRTY')
    AND coalesce(ci, '') NOT IN ('PENDING', 'EXPECTED')
)
SELECT f.id, f.url, f.repo, f.number, f.branch, f.title, f.head_sha, f.problem,
  replace(replace(replace(replace(e.value, '{url}', f.url), '{problem}', f.problem), '{head_sha}', f.head_sha), '{title}', coalesce(f.title, '')) AS prompt
FROM failing f
LEFT JOIN config_entries e ON e.key = 'github.fix_failing_prompt'
