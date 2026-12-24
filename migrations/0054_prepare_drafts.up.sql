-- The owner's own lines on a preparation sheet (B-180), kept until they are in the note.
CREATE TABLE prepare_drafts (
    meeting_id TEXT UNIQUE REFERENCES meetings (id) ON DELETE CASCADE,
    person_id TEXT UNIQUE REFERENCES people (id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK ((meeting_id IS NULL) <> (person_id IS NULL))
);
