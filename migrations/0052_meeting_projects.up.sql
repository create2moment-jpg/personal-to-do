-- 0052 Project pages, step 2 (B-179): a meeting and a series can belong to a project.
-- A meeting of a series follows the series' project until it is changed itself (project_own = 1,
-- and then project_id is its own answer, also when it is none).
ALTER TABLE meetings ADD COLUMN project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;
ALTER TABLE meetings ADD COLUMN project_own INTEGER NOT NULL DEFAULT 0;
ALTER TABLE meeting_series ADD COLUMN project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;
CREATE INDEX ix_meetings_project ON meetings (project_id, start_at) WHERE project_id IS NOT NULL;
CREATE INDEX ix_meeting_series_project ON meeting_series (project_id) WHERE project_id IS NOT NULL;
-- "Activity by week" reads what was saved since a day.
CREATE INDEX ix_audit_entity_at ON audit_log (entity_type, entity_id, at);
-- Time entered on tasks, without reading every other change of them.
CREATE INDEX ix_audit_logged ON audit_log (entity_id, at)
    WHERE entity_type = 'task' AND action = 'update' AND instr(details, '"actual_minutes"');
-- From when on something is recorded: until now a board kept only the time of its last change.
CREATE TABLE recorded_since (what TEXT PRIMARY KEY, at TEXT NOT NULL);
INSERT INTO recorded_since (what, at) VALUES ('board_edits', strftime('%Y-%m-%dT%H:%M:%S+00:00', 'now'));
