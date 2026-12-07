-- 0036 Undoable Prompt Book deletes: a deleted page, section or chapter (its rows, its children and every version's
-- text, exactly as stored) waits here for 30 days. Restoring puts it back under the same ids, with the same revision.
CREATE TABLE book_trash (
    id         TEXT PRIMARY KEY,   -- the node that was deleted (its children are inside the payload)
    book_id    TEXT NOT NULL,
    kind       TEXT NOT NULL,
    title      TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    payload    TEXT NOT NULL       -- JSON: {"nodes": [{column: value}], "versions": [{...}]}
);
CREATE INDEX ix_book_trash_deleted ON book_trash (deleted_at);
