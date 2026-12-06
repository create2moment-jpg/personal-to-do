-- 0030 Undoable note deletes: a deleted note (row + version history, exactly as stored, so a
-- locked note stays encrypted) waits here for 30 days. Restoring puts it back under the same id.
CREATE TABLE note_trash (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    payload    TEXT NOT NULL   -- JSON: {"note": {column: value}, "versions": [{...}]}
);
CREATE INDEX ix_note_trash_deleted ON note_trash (deleted_at);
