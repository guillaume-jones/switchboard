DELETE FROM workstreams.links WHERE item = :id OR ref = 'project:' || :id OR ref = 'todo:' || :id;
DELETE FROM workstreams.items WHERE id = :id
