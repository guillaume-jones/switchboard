-- an external ref renamed: links and the to-dos made for it follow it
UPDATE OR IGNORE workstreams.links
SET ref = :to, label = iif(label = substr(:ref, instr(:ref, ':') + 1), substr(:to, instr(:to, ':') + 1), label)
WHERE ref = :ref;
DELETE FROM workstreams.links WHERE ref = :ref;
UPDATE workstreams.items SET made_for = :to WHERE made_for = :ref
