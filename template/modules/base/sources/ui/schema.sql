CREATE TABLE boards (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  component TEXT NOT NULL,
  props TEXT NOT NULL DEFAULT '{}',
  position INTEGER NOT NULL
);

-- The board each kind of client shows: `desktop` or `mobile`.
CREATE TABLE current (
  client TEXT PRIMARY KEY,
  board TEXT
);

CREATE TABLE tiles (
  grid TEXT NOT NULL,
  id TEXT NOT NULL,
  component TEXT NOT NULL,
  props TEXT NOT NULL DEFAULT '{}',
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  w INTEGER NOT NULL,
  h INTEGER NOT NULL,
  list_h INTEGER, -- rows in the phone list layout; NULL sizes the tile by its content
  PRIMARY KEY (grid, id)
);

-- Visited places per client, newest at the highest seq: a board, with the props it had then.
CREATE TABLE history (
  client TEXT NOT NULL,
  seq INTEGER NOT NULL,
  board TEXT NOT NULL,
  session TEXT, -- @deprecated replaced by props
  props TEXT,
  PRIMARY KEY (client, seq)
);

-- The history entry each client is on; back and forward move it.
CREATE TABLE cursor (
  client TEXT PRIMARY KEY,
  seq INTEGER NOT NULL
);

-- The tiles modules place on a grid with `ui.tiles_place`, which `ui.reset` restores.
CREATE TABLE defaults (
  grid TEXT NOT NULL,
  id TEXT NOT NULL,
  component TEXT NOT NULL,
  props TEXT NOT NULL DEFAULT '{}',
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  w INTEGER NOT NULL,
  h INTEGER NOT NULL,
  PRIMARY KEY (grid, id)
);

-- Small card state by key (`useDraft`), shared across cards and devices.
CREATE TABLE drafts (
  key TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- When a notification about each ref was last clicked. The module that owns the ref's type opens it with a rule.
CREATE TABLE ref_clicks (
  ref TEXT PRIMARY KEY,
  clicked_at INTEGER NOT NULL
);

-- The last state of each tile taken off a grid, which `ui.tile_restore` puts back.
CREATE TABLE removed (
  grid TEXT NOT NULL,
  id TEXT NOT NULL,
  component TEXT NOT NULL,
  props TEXT NOT NULL DEFAULT '{}',
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  w INTEGER NOT NULL,
  h INTEGER NOT NULL,
  list_h INTEGER,
  removed_at INTEGER NOT NULL,
  PRIMARY KEY (grid, id)
);
