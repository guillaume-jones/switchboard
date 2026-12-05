SELECT c.client, c.board, b.component, b.props
FROM ui.current c JOIN ui.boards b ON b.id = c.board
