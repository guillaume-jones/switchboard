SELECT 'session:' || id AS ref, title, iif(hidden, 'archived', status) AS status,
  CASE WHEN hidden THEN 'muted' ELSE CASE status
    WHEN 'working' THEN 'info' WHEN 'waiting' THEN 'agents' WHEN 'needs_permission' THEN 'needs' WHEN 'needs_input' THEN 'needs'
    WHEN 'question' THEN 'warn' WHEN 'ready' THEN 'good' WHEN 'errored' THEN 'bad' WHEN 'failure' THEN 'bad' END
  END AS tone, message_at AS updated
FROM sessions_states
