-- Open points (B-121): one row for every checklist line of a note that is not locked, written in
-- the same transaction as the note. It is made from the text and can be made again from it.
CREATE TABLE note_points (
    note_id  TEXT NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    heading  TEXT NOT NULL,
    text     TEXT NOT NULL,
    done     INTEGER NOT NULL,
    task     TEXT,
    digest   TEXT NOT NULL,
    names    TEXT NOT NULL,
    PRIMARY KEY (note_id, position)
);

-- What the app still has to work out from data already here (SQL cannot read a checklist): done
-- once at the next start, in one transaction, and the row is removed. No note is changed.
CREATE TABLE upgrade_steps (
    name TEXT PRIMARY KEY
);
INSERT INTO upgrade_steps (name) VALUES ('note_points');
