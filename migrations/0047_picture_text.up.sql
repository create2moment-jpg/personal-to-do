-- Words read from pictures of notes and boards (B-129). Kept apart from the note and made from the
-- picture again at any time; a locked picture never has a row.
CREATE TABLE picture_text (
    folder  TEXT NOT NULL,
    name    TEXT NOT NULL,
    text    TEXT NOT NULL,
    read_at TEXT NOT NULL,
    PRIMARY KEY (folder, name)
);
