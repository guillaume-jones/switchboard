INSERT INTO ui.cursor (client, seq) VALUES (:client, 0)
ON CONFLICT (client) DO NOTHING;
INSERT INTO ui.history (client, seq, board, props)
SELECT client, 0, board, props FROM ui_here
WHERE client = :client AND NOT EXISTS (SELECT 1 FROM ui.history WHERE client = :client);
INSERT INTO ui.boards (id, title, component, props, position)
VALUES (:id, :title, :component, :props, (SELECT coalesce(max(position), 0) + 1 FROM ui.boards))
ON CONFLICT (id) DO UPDATE SET title = excluded.title, component = excluded.component, props = excluded.props;
DELETE FROM ui.history WHERE client = :client AND seq > (SELECT seq FROM ui.cursor WHERE client = :client);
INSERT INTO ui.history (client, seq, board, props)
SELECT :client, (SELECT seq FROM ui.cursor WHERE client = :client) + 1, b.id, b.props
FROM ui.boards b
WHERE b.id = :id AND NOT EXISTS (SELECT 1 FROM ui.history h JOIN ui.cursor c ON c.client = h.client AND c.seq = h.seq
  WHERE h.client = :client AND h.board = b.id AND h.props IS b.props);
UPDATE ui.cursor SET seq = coalesce((SELECT max(seq) FROM ui.history WHERE client = :client), seq) WHERE client = :client;
DELETE FROM ui.history WHERE client = :client AND seq <= (SELECT seq FROM ui.cursor WHERE client = :client) - 100;
INSERT INTO ui.boards (id, title, component, props, position)
VALUES ('main', 'Main', 'base/Grid', '{"grid":"main"}', 0)
ON CONFLICT (id) DO NOTHING;
UPDATE ui.boards SET props = h.props
FROM ui.history h JOIN ui.cursor c ON c.client = h.client AND c.seq = h.seq
WHERE h.client = :client AND ui.boards.id = h.board AND h.props IS NOT NULL;
INSERT INTO ui.current (client, board)
SELECT h.client, h.board
FROM ui.history h JOIN ui.cursor c ON c.client = h.client AND c.seq = h.seq
WHERE h.client = :client
ON CONFLICT (client) DO UPDATE SET board = excluded.board
