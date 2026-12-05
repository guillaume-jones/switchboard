INSERT INTO sessions.subagents (id, session, description, agent_type, background, tool_id)
SELECT :payload ->> '$.id', :payload ->> '$.session', :payload ->> '$.description', :payload ->> '$.agentType',
  :payload ->> '$.requestShape' = 'background', :payload ->> '$.toolUseId'
WHERE :payload ->> '$.session' IN (SELECT session FROM sessions.transcripts)
ON CONFLICT (id) DO UPDATE SET
  description = excluded.description, agent_type = excluded.agent_type, background = excluded.background, tool_id = excluded.tool_id
