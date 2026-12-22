-- Reverts note_homes. Every note stays, with its text, history and project; areas, own views, home names and
-- "last opened" are dropped. Notes in the trash lose the new fields too, so they can still be restored.
UPDATE note_trash SET payload = json_remove(payload, '$.note.home', '$.note.area_id', '$.note.opened_at');
DROP TRIGGER IF EXISTS notes_project_gone;
DROP TRIGGER IF EXISTS notes_area_gone;
DROP INDEX IF EXISTS ix_notes_order;
DROP INDEX IF EXISTS ix_notes_home;
ALTER TABLE notes DROP COLUMN opened_at;
ALTER TABLE notes DROP COLUMN area_id;
ALTER TABLE notes DROP COLUMN home;
DROP TABLE IF EXISTS note_views;
DROP TABLE IF EXISTS note_home_names;
DROP TABLE IF EXISTS note_areas;
