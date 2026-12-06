SELECT i.id, i.title, i.provisional, i.status, i.cwd, i.host, i.kind, i.short_id, i.live, i.last_message, i.last_prompt, i.decision, i.updated, i.hidden,
  i.unread
FROM sessions_items i
WHERE i.hidden = :hidden AND NOT i.thread AND NOT i.empty AND (NOT :hidden OR coalesce(i.origin IN ('agent', 'automation'), 0) = :agent)
ORDER BY i.message_at DESC
LIMIT :limit
