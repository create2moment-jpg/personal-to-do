-- Every note has exactly one home (B-073): inbox, project (the note's project_id), area (area_id), library or archive.
-- Notes that already have a project go to that project, all others to the Inbox; nothing else about them changes.
-- An archived note keeps its project_id / area_id, so the app can say where it came from.
CREATE TABLE note_areas (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    parent_id  TEXT REFERENCES note_areas (id) ON DELETE CASCADE,
    position   REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX ix_note_areas_parent ON note_areas (parent_id, position);

-- The owner's own names for the five homes; a home without a row has its standard name.
CREATE TABLE note_home_names (
    home TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- The owner's own saved views (B-074); the filter is JSON, so it can grow without a migration.
CREATE TABLE note_views (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    filter     TEXT NOT NULL,
    position   REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

ALTER TABLE notes ADD COLUMN home TEXT NOT NULL DEFAULT 'inbox';
ALTER TABLE notes ADD COLUMN area_id TEXT REFERENCES note_areas (id) ON DELETE SET NULL;
ALTER TABLE notes ADD COLUMN opened_at TEXT;
UPDATE notes SET home = 'project' WHERE project_id IS NOT NULL;

-- Counts and lists read these columns from the index, never the notes' text.
CREATE INDEX ix_notes_home ON notes (home, project_id, area_id, starred, updated_at);
CREATE INDEX ix_notes_order ON notes (starred, updated_at);

-- A home is never lost: when a project or area goes away by any path, its notes are in the Inbox.
CREATE TRIGGER notes_project_gone AFTER UPDATE OF project_id ON notes
WHEN new.project_id IS NULL AND new.home = 'project' BEGIN
    UPDATE notes SET home = 'inbox' WHERE id = new.id;
END;
CREATE TRIGGER notes_area_gone AFTER UPDATE OF area_id ON notes
WHEN new.area_id IS NULL AND new.home = 'area' BEGIN
    UPDATE notes SET home = 'inbox' WHERE id = new.id;
END;
