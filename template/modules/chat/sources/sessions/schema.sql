CREATE TABLE items (
  id TEXT PRIMARY KEY NOT NULL,
  agent TEXT NOT NULL,
  title TEXT,
  status TEXT NOT NULL,
  cwd TEXT,
  run_id TEXT,
  raw TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  host TEXT,
  entrypoint TEXT,
  last_message TEXT,
  last_prompt TEXT,
  decision TEXT,
  answer TEXT,
  origin TEXT,
  backend TEXT,
  message_at INTEGER
);
CREATE INDEX items_run ON items (run_id);
CREATE INDEX items_updated ON items (updated_at);

CREATE TABLE transcripts (
  session TEXT PRIMARY KEY NOT NULL,
  opened_at INTEGER NOT NULL
);

CREATE TABLE messages (
  uuid TEXT PRIMARY KEY NOT NULL,
  session TEXT NOT NULL,
  at TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  tokens INTEGER,
  model TEXT,
  tool_id TEXT,
  tool_name TEXT,
  is_error INTEGER
);
CREATE INDEX messages_session ON messages (session, at);
CREATE INDEX messages_at ON messages (at);

CREATE TABLE hidden (
  session TEXT PRIMARY KEY NOT NULL,
  hidden_at INTEGER NOT NULL
);

CREATE TABLE attachments (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Claude Code's own view of its sessions (`claude agents --json --all`): background sessions and interactive ones still open.
CREATE TABLE agents (
  session TEXT PRIMARY KEY NOT NULL,
  short_id TEXT,
  kind TEXT NOT NULL,
  state TEXT,
  name TEXT,
  cwd TEXT,
  live INTEGER NOT NULL,
  started_at INTEGER,
  changed_at INTEGER NOT NULL
);

-- Follow-ups waiting to be sent by the sessions-flush rule, one merged message per session: with interject at once, else once Claude's turn ends.
CREATE TABLE queue (
  session TEXT PRIMARY KEY NOT NULL,
  text TEXT NOT NULL,
  files TEXT NOT NULL,
  interject INTEGER NOT NULL,
  queued_at INTEGER NOT NULL,
  error TEXT,
  held INTEGER NOT NULL DEFAULT 0 -- set by sessions.stop, so only queue_send or a new follow-up sends it
);

-- @deprecated replaced by in_flight, which keeps one row per message instead of per session
CREATE TABLE sending (
  session TEXT PRIMARY KEY NOT NULL,
  text TEXT NOT NULL,
  files TEXT NOT NULL,
  interject INTEGER NOT NULL,
  run_id TEXT,
  started_at INTEGER NOT NULL,
  sent_at INTEGER,
  acked INTEGER NOT NULL DEFAULT 0 -- @deprecated nothing reads or writes it
);

-- Follow-ups sessions.flush took from the queue, one per flush run, until Claude takes one: a reported prompt holding its `prompt`, the text as sent.
CREATE TABLE in_flight (
  run_id TEXT PRIMARY KEY NOT NULL,
  session TEXT NOT NULL,
  text TEXT NOT NULL,
  files TEXT NOT NULL,
  interject INTEGER NOT NULL,
  prompt TEXT,
  started_at INTEGER NOT NULL,
  sent_at INTEGER
);

-- Prompts Claude took that held none of the messages in flight to their session.
CREATE TABLE unmatched (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL,
  prompt TEXT NOT NULL,
  in_flight TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE TABLE drafts (
  key TEXT PRIMARY KEY NOT NULL,
  text TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Titles set by hand, overriding the derived one.
CREATE TABLE titles (
  session TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  renamed_at INTEGER NOT NULL
);

-- Folders chosen by hand: the next resume (sessions.send, sessions.open) runs there. Cleared once a hook reports the session in it.
CREATE TABLE folders (
  session TEXT PRIMARY KEY NOT NULL,
  cwd TEXT NOT NULL,
  moved_at INTEGER NOT NULL
);

-- Slash commands Claude reported for a folder in its last init event (sessions.serve).
CREATE TABLE commands (
  cwd TEXT NOT NULL,
  name TEXT NOT NULL,
  skill INTEGER NOT NULL DEFAULT 0, -- Claude can load it itself, so a message starting with it can be sent as text
  PRIMARY KEY (cwd, name)
);

CREATE TABLE command_uses (
  name TEXT PRIMARY KEY NOT NULL,
  used_at INTEGER NOT NULL
);
CREATE INDEX command_uses_used ON command_uses (used_at);

-- When the user last viewed each session's transcript: a session that ended a turn since is unread.
CREATE TABLE seen (
  session TEXT PRIMARY KEY NOT NULL,
  seen_at INTEGER NOT NULL
);

-- Sessions the user asked to be notified about after every turn.
CREATE TABLE watches (
  session TEXT PRIMARY KEY NOT NULL,
  armed_at INTEGER NOT NULL,
  sticky INTEGER NOT NULL DEFAULT 0 -- @deprecated every watch notifies after every turn
);

-- The model picked for a session, which it resumes on from its next message or open on.
CREATE TABLE models (
  session TEXT PRIMARY KEY NOT NULL,
  model TEXT NOT NULL,
  set_at INTEGER NOT NULL
);

-- Subagents of transcribed sessions, from Claude Code's subagents/agent-<id>.jsonl lines and .meta.json.
CREATE TABLE subagents (
  id TEXT PRIMARY KEY NOT NULL,
  session TEXT NOT NULL,
  description TEXT,
  agent_type TEXT,
  background INTEGER,
  activity TEXT,
  started_at TEXT,
  updated_at TEXT,
  done INTEGER,
  tool_id TEXT,
  model TEXT,
  effort TEXT,
  cwd TEXT,
  -- needs_permission or needs_input while the subagent itself waits on the user (sessions.claude_hook), or errored after an API error; cleared by a later line
  status TEXT,
  status_at INTEGER,
  -- the subagent that started this one, for subagents of subagents
  parent TEXT,
  -- context size as of its latest reply
  tokens INTEGER
);
CREATE INDEX subagents_session ON subagents (session);

-- A user message being edited from Switchboard: it and later messages are hidden, and its session's next send resumes Claude just before it (sessions.serve rewind) and deletes them.
CREATE TABLE rewinds (
  session TEXT PRIMARY KEY NOT NULL,
  uuid TEXT NOT NULL,
  at TEXT NOT NULL
);

-- @deprecated sessions.transcript loads only the active branch instead
CREATE TABLE dropped (
  uuid TEXT PRIMARY KEY NOT NULL,
  session TEXT NOT NULL,
  pending INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX dropped_session ON dropped (session);

-- @deprecated streaming partial messages was dropped
CREATE TABLE streams (
  session TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  label TEXT,
  text TEXT NOT NULL,
  started_at TEXT NOT NULL
);

-- Files and the terminal open in a chat's preview (`terminal`, `diff` or `doc:<path>`); closed ones keep `closed_at` so they can be reopened.
CREATE TABLE previews (
  session TEXT NOT NULL,
  tab TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  PRIMARY KEY (session, tab)
);

-- Per client (`desktop` or `mobile`): the chat's selected preview tab, and whether its preview is shown.
CREATE TABLE preview_state (
  session TEXT NOT NULL,
  client TEXT NOT NULL,
  active TEXT,
  shown INTEGER NOT NULL,
  PRIMARY KEY (session, client)
);

-- What the chats index (indexes/chats.json) searches, from every transcript line (sessions-search-lines):
-- each prompt and reply's text, without tool calls, tool results or thinking. Text is last, so counts and dates skip it.
CREATE TABLE search_texts (
  uuid TEXT PRIMARY KEY NOT NULL,
  session TEXT NOT NULL,
  at TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX search_texts_session ON search_texts (session, at);

-- Files a session or its subagents wrote, edited, moved, deleted or formatted, as they were first touched: from Write, Edit,
-- MultiEdit and NotebookEdit calls (search_add), and from Bash calls once sessions.search-bash parsed them (tool `Bash`).
CREATE TABLE search_files (
  session TEXT NOT NULL,
  path TEXT NOT NULL,
  tool TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (session, path)
);

-- Which API served a session's replies, from their message ids: `bedrock` for msg_bdrk_ ids, `anthropic` for other msg_ ids.
CREATE TABLE search_providers (
  session TEXT NOT NULL,
  provider TEXT NOT NULL,
  PRIMARY KEY (session, provider)
);

-- Bash calls of every session and its subagents, for sessions.search-bash to find the files they touched; parsed_at once it has.
CREATE TABLE search_commands (
  id TEXT PRIMARY KEY NOT NULL,
  session TEXT NOT NULL,
  at TEXT NOT NULL,
  cwd TEXT,
  parsed_at INTEGER,
  command TEXT NOT NULL
);
CREATE INDEX search_commands_pending ON search_commands (at) WHERE parsed_at IS NULL;
CREATE INDEX search_commands_at ON search_commands (at);
CREATE INDEX search_commands_session ON search_commands (session, cwd, at);

-- Whether a folder typed into a folder field exists, as last checked by sessions.check-folder.
CREATE TABLE folder_checks (
  path TEXT PRIMARY KEY, -- as given, e.g. ~/code/app
  found INTEGER NOT NULL,
  checked_at INTEGER NOT NULL,
  children TEXT -- JSON array of subfolder names
);

-- A session forked from parent at its message uuid (sessions.start fork), shown as a thread under that message (sessions.threads) and left out of the chat list until opened as a chat (opened_at). The fork's copy of the earlier messages keeps their uuids, which sessions.messages already holds for parent, so sessions.transcript reads them from parent.
CREATE TABLE forks (
  session TEXT PRIMARY KEY NOT NULL,
  parent TEXT NOT NULL,
  uuid TEXT NOT NULL,
  opened_at INTEGER
);

-- Thinking level a chat was started with (sessions.start), passed again whenever sessions.send resumes it.
CREATE TABLE efforts (
  session TEXT PRIMARY KEY NOT NULL,
  effort TEXT NOT NULL
);

-- Default thinking level per model, from modelSettings in ~/.claude/settings.json (sessions.efforts).
CREATE TABLE model_efforts (
  model TEXT PRIMARY KEY NOT NULL,
  effort TEXT NOT NULL
);

-- What a chat was started about (`project:5`, `pr:<url>`), for the modules those refs belong to.
CREATE TABLE contexts (
  session TEXT NOT NULL,
  ref TEXT NOT NULL,
  PRIMARY KEY (session, ref)
);

-- Refs another module links a chat to, with their titles, mirrored whole per chat by sessions.linked_set for search.
CREATE TABLE linked (
  session TEXT PRIMARY KEY NOT NULL,
  refs TEXT NOT NULL, -- JSON array of refs
  titles TEXT NOT NULL, -- JSON array, one per ref
  rev INTEGER NOT NULL -- bumped by every set, so a rule keyed on it fires again after each change
);

-- Permission mode each session last ran in, from its hooks or, for held ones, Claude's output (sessions.serve).
CREATE TABLE permission_modes (
  session TEXT PRIMARY KEY NOT NULL,
  mode TEXT NOT NULL
);

-- Tools a chat was started without (sessions.start disallowed), space-separated, disabled again whenever it resumes or is forked.
CREATE TABLE disallowed (
  session TEXT PRIMARY KEY NOT NULL,
  tools TEXT NOT NULL
);

-- What a chat's agent shows under its header, read from data/panels/<session>.html and .json by sessions.panel.
CREATE TABLE panels (
  session TEXT PRIMARY KEY NOT NULL,
  html TEXT NOT NULL,
  data TEXT NOT NULL, -- the .json file as written, empty without one
  error TEXT NOT NULL DEFAULT '' -- the page's latest error in an open chat
);
