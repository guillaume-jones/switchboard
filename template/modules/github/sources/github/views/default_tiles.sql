SELECT 'main' AS grid, json_array(json_object('id', 'prs', 'component', 'github/PRs', 'x', 12, 'y', 0, 'w', 12, 'h', 16)) AS tiles
UNION ALL
SELECT 'project-header', json_array(json_object('id', 'open-repos', 'component', 'github/OpenRepos', 'x', 0, 'y', 0, 'w', 1, 'h', 1))
UNION ALL
SELECT 'project:' || p.id, json_array(
  json_object('id', 'prs', 'component', 'github/PRs', 'props', json_object('project', p.id), 'x', 12, 'y', 0, 'w', 12, 'h', 8)
)
FROM workstreams_items p
WHERE p.list = 'projects'
