SELECT id, url, title, folder, head_sha, bot_comment_at
FROM github_prs
WHERE is_open AND NOT draft AND folder IS NOT NULL AND NOT agent_active AND head_sha IS NOT NULL
  AND bot_comment_at IS NOT NULL AND NOT ci_failing AND coalesce(merge_state, '') <> 'DIRTY'
