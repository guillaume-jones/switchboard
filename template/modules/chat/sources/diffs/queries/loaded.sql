SELECT root, rev, hash FROM diffs.patches WHERE root IN (SELECT value FROM json_each(:roots))
