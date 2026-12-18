-- PRs an agent just opened with `gh pr create`, by chat; those its subagents opened are matched by title, as their output isn't kept
WITH found AS (
  SELECT session, command, output, instr(output, 'https://github.com/') AS at,
    iif(instr(command, '--title "'), substr(command, instr(command, '--title "') + 9), '') AS title_rest
  FROM sessions_recent_bash
  WHERE command LIKE '%gh pr create%' AND output LIKE '%https://github.com/%/pull/%'
), opened AS (
  SELECT DISTINCT session, rtrim(substr(output, at, instr(substr(output, at) || char(10), char(10)) - 1), ' ' || char(9, 13)) AS url,
    nullif(substr(title_rest, 1, instr(title_rest, '"') - 1), '') AS title
  FROM found
  WHERE at <= 3 OR substr(output, at - 1, 1) = char(10)
  UNION
  SELECT c.session, p.url, p.title
  FROM sessions_recent_commands c
  JOIN github_prs p ON instr(c.command, '--title "' || p.title || '"') > 0
    AND p.created_at BETWEEN unixepoch(c.at, 'subsec') * 1000 - 60000 AND unixepoch(c.at, 'subsec') * 1000 + 600000
  WHERE c.command LIKE '%gh pr create%'
)
SELECT o.session, o.url, replace(substr(o.url, 20), '/pull/', '#') AS label, coalesce(p.title, o.title, s.title, o.url) AS title
FROM opened o
LEFT JOIN github_prs p ON p.url = o.url
LEFT JOIN sessions_items s ON s.id = o.session
WHERE o.url GLOB 'https://github.com/*/*/pull/[0-9]*' AND o.url NOT GLOB '*/pull/*[^0-9]*'
