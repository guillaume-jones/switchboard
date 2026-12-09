-- Links between chats and the PRs they just opened: the PR onto the chat's to-do (else project), or the chat onto the PR's
WITH chat_items AS (
  SELECT substr(ref, 9) AS session, item, row_number() OVER (PARTITION BY ref ORDER BY item_list = 'projects', item DESC) AS n
  FROM workstreams_refs
  WHERE ref LIKE 'session:%'
), pr_items AS (
  SELECT substr(ref, 4) AS url, min(item) AS item FROM workstreams_refs WHERE ref LIKE 'pr:%' GROUP BY ref
)
SELECT c.item, 'pr:' || o.url AS ref, o.label
FROM github_session_prs o
JOIN chat_items c ON c.session = o.session AND c.n = 1
WHERE NOT EXISTS (SELECT 1 FROM workstreams_refs l WHERE l.item = c.item AND l.ref = 'pr:' || o.url)
UNION ALL
SELECT p.item, 'session:' || o.session, ''
FROM github_session_prs o
JOIN pr_items p ON p.url = o.url
WHERE o.session NOT IN (SELECT session FROM chat_items)
