-- 0055 Prepare me, step 3 (B-180): a review or development dialogue. What the owner typed for it
-- is one JSON document in "content"; while its note is locked it is stored encrypted ("sealed").
-- note_id has no foreign key: a note in the trash is still that note, and comes back.
CREATE TABLE dialogues (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('review', 'development', 'other')),
    day TEXT NOT NULL,
    period_from TEXT NOT NULL,
    period_to TEXT NOT NULL,
    -- no foreign key: an occasion of a person who is gone stays theirs, and no other takes it up
    person_id TEXT,
    review_id TEXT REFERENCES reviews (id) ON DELETE SET NULL,
    meeting_id TEXT REFERENCES meetings (id) ON DELETE SET NULL,
    note_id TEXT,
    content TEXT NOT NULL,
    sealed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
-- Every note that was ever made as such a page. Kept when the occasion is deleted or the note
-- loses its tag: what collects notes by a person, and what the model reads, leaves these out.
CREATE TABLE dialogue_pages (note_id TEXT PRIMARY KEY);
CREATE INDEX ix_dialogues_day ON dialogues (day);
CREATE INDEX ix_dialogues_note ON dialogues (note_id) WHERE note_id IS NOT NULL;
