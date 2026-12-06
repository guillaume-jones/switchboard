SELECT ref, title, status, tone
FROM core_ref_details
WHERE coalesce(tone, '') <> 'muted' AND title LIKE '%' || :text || '%'
ORDER BY updated DESC
LIMIT :limit
