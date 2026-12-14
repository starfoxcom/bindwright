-- Adds the local_checked count (checked PRs counted from local review rounds, rules.js REVIEWS)
-- to a database made before it. A database made from schema.sql already has this column: run
-- this only on an older one.
ALTER TABLE projects ADD COLUMN local_checked INTEGER NOT NULL DEFAULT 0;
