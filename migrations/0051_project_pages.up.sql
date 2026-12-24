-- 0051 Project pages (B-179): what kind of stream a project is (the present ones have an end, so
-- nothing changes by itself) and the user's own one line saying what comes next. The index is for
-- the page: telling a task from a step of another task no longer reads the whole task table.
ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'outcome' CHECK (kind IN ('ongoing', 'outcome'));
ALTER TABLE projects ADD COLUMN next_step TEXT NOT NULL DEFAULT '';
CREATE INDEX ix_tasks_containers ON tasks (id) WHERE kind <> 'task';
