INSERT INTO core.ref_types (type, module, renderer, label, pattern, view, grouped, sort, inherits)
SELECT value ->> '$.type', value ->> '$.module', value ->> '$.renderer', value ->> '$.label', value ->> '$.pattern',
  value ->> '$.view', value ->> '$.grouped', value ->> '$.sort', value ->> '$.inherits'
FROM json_each(:payload)
WHERE true
ON CONFLICT (type) DO NOTHING
