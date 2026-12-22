-- 0039 Scratchpad: plain-text pads for drafts and copied commands. The text is stored exactly as typed.
-- `rev` goes up with every change, so a save based on an older revision is refused instead of overwriting.
-- `archived_at` set = closed tab (kept, searchable in the Archive list); `deleted_at` set = in "Recently deleted"
-- until the owner deletes it for good (nothing is removed automatically). Pads are never indexed for search or sent to AI.
CREATE TABLE scratch_pads (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL DEFAULT '',
    body        TEXT NOT NULL DEFAULT '',
    position    REAL NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    archived_at TEXT,
    deleted_at  TEXT,
    rev         INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX ix_scratch_state ON scratch_pads (deleted_at, archived_at, position);
