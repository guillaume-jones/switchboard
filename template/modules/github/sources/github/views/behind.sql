SELECT id, url, repo, number, head_sha
FROM github_prs
WHERE is_open AND NOT draft AND merge_state = 'BEHIND' AND coalesce(review_decision, 'APPROVED') = 'APPROVED'
  AND NOT ci_failing AND head_sha IS NOT NULL
