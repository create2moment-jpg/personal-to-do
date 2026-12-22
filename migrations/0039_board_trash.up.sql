-- 0039 Undoable board deletes: a deleted board stays where it is (items, comments, pictures, links), marked with
-- the time it was deleted, and stays until the person deletes it for good. Restoring clears the mark.
ALTER TABLE boards ADD COLUMN deleted_at TEXT;
CREATE INDEX ix_boards_deleted ON boards (deleted_at);
