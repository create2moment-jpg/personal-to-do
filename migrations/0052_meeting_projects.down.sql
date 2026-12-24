DROP TABLE recorded_since;
DROP INDEX ix_audit_logged;
DROP INDEX ix_audit_entity_at;
DROP INDEX ix_meeting_series_project;
DROP INDEX ix_meetings_project;
ALTER TABLE meeting_series DROP COLUMN project_id;
ALTER TABLE meetings DROP COLUMN project_own;
ALTER TABLE meetings DROP COLUMN project_id;
