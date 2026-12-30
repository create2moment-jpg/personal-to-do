-- 0056 Properties of notes and tables of notes (B-068). A property belongs to the workspace.
-- Removing a property or an option only marks it, so Undo and a note back from the trash find it.
CREATE TABLE note_properties (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('choice', 'person', 'date', 'text', 'number', 'yesno')),
    options TEXT NOT NULL DEFAULT '[]',
    position REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    removed_at TEXT
);
CREATE UNIQUE INDEX ux_note_properties_name ON note_properties (name COLLATE NOCASE)
    WHERE removed_at IS NULL;
-- "value" is JSON. A locked note has no rows here: see note_property_seals.
CREATE TABLE note_property_values (
    note_id TEXT NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
    property_id TEXT NOT NULL REFERENCES note_properties (id) ON DELETE CASCADE,
    value TEXT NOT NULL,
    PRIMARY KEY (note_id, property_id)
);
CREATE INDEX ix_note_property_values_property ON note_property_values (property_id);
-- Whatever writes: no plain value for a locked note.
CREATE TRIGGER note_property_values_locked_i BEFORE INSERT ON note_property_values
WHEN (SELECT locked FROM notes WHERE id = NEW.note_id) = 1
BEGIN SELECT RAISE(ABORT, 'a locked note has no plain values'); END;
CREATE TRIGGER note_property_values_locked_u BEFORE UPDATE ON note_property_values
WHEN (SELECT locked FROM notes WHERE id = NEW.note_id) = 1
BEGIN SELECT RAISE(ABORT, 'a locked note has no plain values'); END;
-- All values of a locked note as one encrypted JSON object.
CREATE TABLE note_property_seals (
    note_id TEXT PRIMARY KEY REFERENCES notes (id) ON DELETE CASCADE,
    sealed TEXT NOT NULL
);
-- How the table of a place is set up. No foreign key: a folder that comes back finds its table.
CREATE TABLE note_tables (
    place TEXT PRIMARY KEY,
    settings TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
