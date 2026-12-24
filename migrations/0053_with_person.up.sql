-- 0053 Prepare me, step 1 (B-180): a task can be with somebody. It stays the owner's task;
-- with_since is when it was handed to the person it is with now.
ALTER TABLE tasks ADD COLUMN with_person_id TEXT REFERENCES people (id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN with_since TEXT;
CREATE INDEX ix_tasks_with ON tasks (with_person_id) WHERE with_person_id IS NOT NULL;
