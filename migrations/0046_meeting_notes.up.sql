-- The meeting page (B-119): the one note of a meeting, and the template chosen for a series.
-- note_id has no foreign key on purpose: a deleted note is moved to note_trash and can come back
-- with the same id, and the meeting must still know it then.
CREATE TABLE meeting_notes (
    meeting_id TEXT PRIMARY KEY REFERENCES meetings (id) ON DELETE CASCADE,
    note_id    TEXT NOT NULL UNIQUE
);

CREATE TABLE series_templates (
    series_key  TEXT PRIMARY KEY REFERENCES meeting_series (series_key) ON DELETE CASCADE,
    template_id TEXT NOT NULL
);

-- A meeting that may take over another's note, as the import that made it and cancelled that one
-- found them: nothing else is ever offered.
CREATE TABLE meeting_offers (
    meeting_id   TEXT PRIMARY KEY REFERENCES meetings (id) ON DELETE CASCADE,
    from_meeting TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE
);
CREATE INDEX ix_meeting_offers_from ON meeting_offers (from_meeting);
