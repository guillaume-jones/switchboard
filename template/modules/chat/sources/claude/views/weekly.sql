SELECT u.raw ->> '$.percent' AS percent, u.raw ->> '$.resets' AS resets, u.raw ->> '$.resets_at' AS resets_at, u.fetched_at
FROM claude.usage AS u
