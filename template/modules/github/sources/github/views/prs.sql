SELECT p.url AS id, p.url, p.repo, p.number, p.title, p.ci, p.merge_state, p.new_comments, p.folder,
  p.raw ->> '$.autoMergeRequest.enabledAt' IS NOT NULL AS auto_merge, coalesce(p.raw ->> '$.isInMergeQueue', 0) AS queued,
  p.created_at, p.closed_at, p.state = 'OPEN' AS is_open, p.raw ->> '$.headRefName' AS branch, p.raw ->> '$.baseRefName' AS base,
  CASE
    WHEN p.state <> 'OPEN' THEN lower(p.state)
    WHEN p.draft THEN 'draft'
    WHEN p.review_decision = 'CHANGES_REQUESTED' OR p.new_comments > 0 THEN 'commented'
    WHEN p.ci_failing OR p.merge_state = 'DIRTY' THEN 'needs_action'
    WHEN p.review_decision = 'APPROVED' THEN 'ready'
    WHEN EXISTS (SELECT 1 FROM github.posts po WHERE po.url = p.url) THEN 'awaiting_review'
    ELSE 'opened'
  END AS status,
  p.draft, p.review_decision, p.ci_failing, coalesce(p.agent_active, 0) AS agent_active, p.bot_comment_at,
  p.raw ->> '$.commits.nodes[0].commit.oid' AS head_sha,
  coalesce(unixepoch(p.raw ->> '$.updatedAt') * 1000, p.closed_at, p.created_at) AS updated_at,
  (SELECT min(po.posted_at) FROM github.posts po WHERE po.url = p.url) AS posted_at,
  (SELECT json_group_array(json_object('ref', po.ref, 'label', po.label, 'posted_at', po.posted_at))
   FROM (SELECT po.ref, po.label, po.posted_at FROM github.posts po WHERE po.url = p.url ORDER BY po.posted_at) po) AS posts
FROM (
  SELECT pr.url, pr.repo, pr.number, pr.title, pr.state, pr.draft, pr.review_decision, pr.merge_state, pr.ci, pr.new_comments,
    pr.folder, pr.created_at, pr.closed_at, pr.raw, pr.agent_active, pr.bot_comment_at,
    coalesce(pr.ci, '') IN ('FAILURE', 'ERROR') AND (
      pr.raw -> '$.commits.nodes[0].commit.statusCheckRollup.contexts' IS NULL OR EXISTS (
        SELECT 1 FROM json_each(pr.raw, '$.commits.nodes[0].commit.statusCheckRollup.contexts.nodes') c
        WHERE coalesce(c.value ->> '$.conclusion', c.value ->> '$.state')
            IN ('FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE')
          AND NOT EXISTS (
            SELECT 1 FROM json_each(pr.raw, '$.commits.nodes[0].commit.statusCheckRollup.contexts.nodes') later
            WHERE later.value ->> '$.name' = c.value ->> '$.name' AND later.value ->> '$.startedAt' > c.value ->> '$.startedAt'
          )
          AND NOT EXISTS (
            SELECT 1 FROM config_entries e, json_each('["' || replace(replace(replace(replace(replace(
              e.value, '\', '\\'), '"', '\"'), char(13), ''), ',', char(10)), char(10), '","') || '"]') g
            WHERE e.key = 'github.ignored_checks' AND trim(g.value) <> ''
              AND lower(coalesce(c.value ->> '$.name', c.value ->> '$.context')) GLOB lower(trim(g.value))
          )
      )
    ) AS ci_failing
  FROM github.prs pr
) p
