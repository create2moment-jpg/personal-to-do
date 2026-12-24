-- The owner's own lines on a preparation sheet (B-180), kept until they are in the note. A
-- meeting's lines are kept per company: ``audience`` is who the meeting had when they were typed
-- (their ids, sorted, joined by "+") and ``names`` their names then, so that lines typed for one
-- person are never taken for lines for those who joined, or for who is left.
CREATE TABLE prepare_drafts (
    meeting_id TEXT REFERENCES meetings (id) ON DELETE CASCADE,
    person_id TEXT UNIQUE REFERENCES people (id) ON DELETE CASCADE,
    audience TEXT NOT NULL DEFAULT '',
    names TEXT NOT NULL DEFAULT '[]',
    text TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK ((meeting_id IS NULL) <> (person_id IS NULL)),
    UNIQUE (meeting_id, audience)
);
