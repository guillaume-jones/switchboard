-- One row per chat for the chats index: its prompts and replies, the files it touched, and the to-dos and projects linked to it.
WITH links AS (
  SELECT substr(ref, 10) AS session, json_group_array(item) AS items, json_group_array(item_title) AS item_titles,
    group_concat(item) AS links
  FROM workstreams_links WHERE kind = 'session' GROUP BY ref
), files AS (
  SELECT session, json_group_array(path) AS files, count(*) AS file_count FROM sessions.search_files GROUP BY session
)
SELECT s.session, coalesce(i.title, '') AS title, i.cwd AS folder, s.turns, s.last_at,
  (SELECT group_concat(text, char(10) || char(10)) FROM (
    SELECT text FROM sessions.search_texts WHERE session = s.session ORDER BY at
  )) AS transcript,
  coalesce(f.files, '[]') AS files, coalesce(f.file_count, 0) AS file_count,
  coalesce(l.items, '[]') AS items, coalesce(l.item_titles, '[]') AS item_titles, coalesce(l.links, '') AS links
FROM (SELECT session, count(*) AS turns, max(at) AS last_at FROM sessions.search_texts GROUP BY session) AS s
LEFT JOIN sessions_items AS i ON i.id = s.session
LEFT JOIN links AS l ON l.session = s.session
LEFT JOIN files AS f ON f.session = s.session
