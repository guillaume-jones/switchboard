UPDATE OR IGNORE workstreams.links SET ref = CASE kind
    WHEN 'session' THEN 'session:' || substr(ref, 10)
    WHEN 'project' THEN 'project:' || substr(ref, 13)
    ELSE kind || ':' || ref
  END
WHERE ref NOT LIKE kind || ':%'
