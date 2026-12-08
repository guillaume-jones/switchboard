-- One row per chat for the chats index: its prompts and replies, the files it touched, the ids and titles of what it is linked to,
-- and the API that served its replies (`bedrock` if any reply came from it, else `anthropic`).
WITH files AS (
  SELECT session, json_group_array(path) AS files, count(*) AS file_count FROM sessions.search_files GROUP BY session
), linked AS (
  SELECT l.session, (SELECT json_group_array(substr(value, instr(value, ':') + 1)) FROM json_each(l.refs)) AS items,
    l.titles AS item_titles, l.rev
  FROM sessions.linked AS l
), providers AS (
  SELECT session, iif(sum(provider = 'bedrock') > 0, 'bedrock', 'anthropic') AS provider FROM sessions.search_providers GROUP BY session
)
SELECT s.session, coalesce(i.title, '') AS title, i.cwd AS folder, s.turns, s.last_at,
  (SELECT group_concat(text, char(10) || char(10)) FROM (
    SELECT text FROM sessions.search_texts WHERE session = s.session ORDER BY at
  )) AS transcript,
  coalesce(f.files, '[]') AS files, coalesce(f.file_count, 0) AS file_count,
  coalesce(l.items, '[]') AS items, coalesce(l.item_titles, '[]') AS item_titles, coalesce(l.rev, 0) AS rev,
  coalesce(p.provider, 'anthropic') AS provider
FROM (SELECT session, count(*) AS turns, max(at) AS last_at FROM sessions.search_texts GROUP BY session) AS s
LEFT JOIN sessions_items AS i ON i.id = s.session
LEFT JOIN files AS f ON f.session = s.session
LEFT JOIN linked AS l ON l.session = s.session
LEFT JOIN providers AS p ON p.session = s.session
