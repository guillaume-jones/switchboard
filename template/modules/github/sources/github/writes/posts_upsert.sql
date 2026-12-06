INSERT INTO github.posts (url, ref, label, posted_at)
SELECT p.value ->> '$.url', p.value ->> '$.ref', p.value ->> '$.label', p.value ->> '$.posted_at'
FROM json_each(:payload) AS p
WHERE true
ON CONFLICT (url, ref) DO UPDATE SET label = excluded.label, posted_at = excluded.posted_at
