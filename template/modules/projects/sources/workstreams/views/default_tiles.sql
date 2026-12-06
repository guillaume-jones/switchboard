SELECT 'main' AS grid, json_array(json_object('id', 'todo', 'component', 'projects/Todo', 'x', 0, 'y', 0, 'w', 12, 'h', 16)) AS tiles
UNION ALL
SELECT 'chat', json_array(json_object('id', 'links', 'component', 'projects/ChatLinks', 'x', 0, 'y', 0, 'w', 24, 'h', 1))
UNION ALL
SELECT 'new-chat', json_array(json_object('id', 'item', 'component', 'projects/SuggestItem', 'x', 0, 'y', 0, 'w', 24, 'h', 1))
UNION ALL
SELECT 'project:' || p.id, json_array(
  json_object('id', 'todo', 'component', 'projects/Todo', 'props', json_object('project', p.id), 'x', 0, 'y', 0, 'w', 12, 'h', 7),
  json_object('id', 'files', 'component', 'projects/ProjectFiles', 'props', json_object('project', p.id), 'x', 0, 'y', 7, 'w', 12, 'h', 8),
  json_object('id', 'links', 'component', 'projects/ProjectLinks', 'props', json_object('project', p.id), 'x', 12, 'y', 8, 'w', 12, 'h', 7)
)
FROM workstreams_items p
WHERE p.list = 'projects'
