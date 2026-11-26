-- Markdown files as last read by docs.read, for previews.
CREATE TABLE files (
  path TEXT PRIMARY KEY, -- as given, e.g. ~/notes/plan.md
  text TEXT,
  error TEXT,
  read_at INTEGER NOT NULL
);

-- Folders' contents as last listed by docs.watch: paths relative to the folder, folders ending in /. Symlinked folders are followed.
CREATE TABLE trees (
  path TEXT PRIMARY KEY, -- as given
  entries TEXT NOT NULL DEFAULT '[]',
  links TEXT NOT NULL DEFAULT '[]', -- entries that are symlinks, without the trailing /
  truncated INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  read_at INTEGER NOT NULL
);
