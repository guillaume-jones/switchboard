-- Git worktrees (and main checkouts) a session and its subagents worked in that still exist, as last read by diffs.refresh.
CREATE TABLE worktrees (
  session TEXT NOT NULL,
  root TEXT NOT NULL,
  branch TEXT, -- null when detached
  changes INTEGER NOT NULL DEFAULT 0, -- uncommitted files
  base TEXT, -- where the branch left the default branch
  rev TEXT, -- shown by default: `work` with uncommitted changes, else the last commit
  first_at TEXT,
  last_at TEXT,
  wrote_at TEXT, -- when the session last started changing another file in it
  error TEXT,
  checked_at INTEGER NOT NULL,
  commits TEXT NOT NULL DEFAULT '[]', -- JSON array of {sha, at, author, subject}, latest first
  PRIMARY KEY (session, root)
);

CREATE TABLE checks (
  session TEXT PRIMARY KEY NOT NULL,
  checked_at INTEGER NOT NULL
);

-- Diffs by worktree and commit sha, or `work` for uncommitted changes.
CREATE TABLE patches (
  root TEXT NOT NULL,
  rev TEXT NOT NULL,
  hash TEXT NOT NULL,
  loaded_at INTEGER NOT NULL,
  files TEXT NOT NULL, -- JSON array of {path, old, status, binary, adds, dels, hunks, cut, image}
  PRIMARY KEY (root, rev)
);
CREATE INDEX patches_loaded ON patches (loaded_at);

-- Versions of changed images, by git blob id, as last read by diffs.image.
CREATE TABLE images (
  id TEXT PRIMARY KEY NOT NULL,
  loaded_at INTEGER NOT NULL,
  data TEXT NOT NULL, -- base64
  -- For an image stored smaller than it is: the type stored, and the original's size.
  type TEXT,
  bytes INTEGER,
  width INTEGER,
  height INTEGER
);
CREATE INDEX images_loaded ON images (loaded_at);
