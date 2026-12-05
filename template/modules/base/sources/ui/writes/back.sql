UPDATE ui.cursor SET seq = coalesce((
  SELECT max(h.seq) FROM ui.history h
  WHERE h.client = :client AND h.seq < ui.cursor.seq AND h.board IN (SELECT b.id FROM ui.boards b)
), seq)
WHERE client = :client;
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
