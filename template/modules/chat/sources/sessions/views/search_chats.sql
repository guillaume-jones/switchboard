-- One row per chat for the chats index: its prompts and replies, and the files it touched.
WITH files AS (
  SELECT session, json_group_array(path) AS files, count(*) AS file_count FROM sessions.search_files GROUP BY session
)
SELECT s.session, coalesce(i.title, '') AS title, i.cwd AS folder, s.turns, s.last_at,
  (SELECT group_concat(text, char(10) || char(10)) FROM (
    SELECT text FROM sessions.search_texts WHERE session = s.session ORDER BY at
  )) AS transcript,
  coalesce(f.files, '[]') AS files, coalesce(f.file_count, 0) AS file_count
FROM (SELECT session, count(*) AS turns, max(at) AS last_at FROM sessions.search_texts GROUP BY session) AS s
LEFT JOIN sessions_items AS i ON i.id = s.session
LEFT JOIN files AS f ON f.session = s.session
