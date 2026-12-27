INSERT INTO diffs.patches (root, rev, hash, loaded_at, files)
SELECT value ->> '$.root', value ->> '$.rev', value ->> '$.hash', CAST(unixepoch('subsec') * 1000 AS INTEGER), value ->> '$.files'
FROM json_each(:payload, '$.patches') WHERE true
ON CONFLICT (root, rev) DO UPDATE SET hash = excluded.hash, loaded_at = excluded.loaded_at, files = excluded.files;
UPDATE diffs.patches SET loaded_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE (root, rev) IN (SELECT value ->> '$.root', value ->> '$.rev' FROM json_each(:payload, '$.used'))
  AND loaded_at < (unixepoch() - 86400) * 1000;
DELETE FROM diffs.patches WHERE loaded_at < (unixepoch() - 7 * 86400) * 1000;
INSERT INTO diffs.worktrees (session, root, branch, changes, base, rev, first_at, last_at, wrote_at, error, commits, checked_at)
SELECT :payload ->> '$.session', value ->> '$.root', value ->> '$.branch', value ->> '$.changes', value ->> '$.base', value ->> '$.rev',
  value ->> '$.first_at', value ->> '$.last_at', value ->> '$.wrote_at', value ->> '$.error', value ->> '$.commits',
  CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM json_each(:payload, '$.worktrees') WHERE true
ON CONFLICT (session, root) DO UPDATE SET
  branch = excluded.branch, changes = excluded.changes, base = excluded.base, rev = excluded.rev, first_at = excluded.first_at,
  last_at = excluded.last_at, wrote_at = excluded.wrote_at, error = excluded.error, commits = excluded.commits,
  checked_at = excluded.checked_at;
DELETE FROM diffs.worktrees
WHERE session = :payload ->> '$.session' AND root NOT IN (SELECT value FROM json_each(:payload, '$.roots'));
DELETE FROM diffs.worktrees WHERE checked_at < (unixepoch() - 30 * 86400) * 1000;
INSERT INTO diffs.checks (session, checked_at) VALUES (:payload ->> '$.session', CAST(unixepoch('subsec') * 1000 AS INTEGER))
ON CONFLICT (session) DO UPDATE SET checked_at = excluded.checked_at;
DELETE FROM diffs.checks WHERE checked_at < (unixepoch() - 30 * 86400) * 1000
