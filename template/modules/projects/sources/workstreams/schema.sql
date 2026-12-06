CREATE TABLE items (
  id INTEGER PRIMARY KEY,
  list TEXT NOT NULL DEFAULT 'default', -- to-dos: default (Now) | later | blocked; projects: projects; merged: absorbed into another item
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  due TEXT, -- YYYY-MM-DD
  position REAL NOT NULL, -- manual order within the list; moves pick a value between the new neighbours
  done_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  folder TEXT, -- projects: where new chats start, as typed (~/ or a name under ~/Documents)
  notes_file TEXT, -- @deprecated replaced by scratch, whose docs can be pinned as ProjectDoc tiles
  scratch TEXT, -- projects: ~/ path of a folder for plans, notes and agents' temporary files, usually <folder>/temp/<title>
  is_new INTEGER NOT NULL DEFAULT 0, -- created or reopened by an automation and not looked at since
  made_for TEXT -- the ref an automation made this to-do for (add_for); linking that ref to another item absorbs it
);
CREATE INDEX items_list ON items (list, position);

-- What an item ties together: refs like `session:<id>`, `project:<id>`, `pr:<url>` or `url:<url>`.
CREATE TABLE links (
  item INTEGER NOT NULL,
  ref TEXT NOT NULL,
  kind TEXT NOT NULL, -- @deprecated the ref's type, before the colon
  label TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (item, ref)
);
CREATE INDEX links_ref ON links (ref);
