SELECT s.key, coalesce(e.value, s.default_value) AS value
FROM core_settings s
LEFT JOIN config.entries e ON e.key = s.key
UNION ALL
SELECT e.key, e.value
FROM config.entries e
WHERE e.key NOT IN (SELECT s.key FROM core_settings s)
