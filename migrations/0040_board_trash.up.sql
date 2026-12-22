-- 0040 Undoable board deletes: a deleted board stays where it is (items, comments, pictures, links), marked with
-- the time it was deleted, and stays until the person deletes it for good. Restoring clears the mark.
ALTER TABLE boards ADD COLUMN deleted_at TEXT;
CREATE INDEX ix_boards_deleted ON boards (deleted_at);
-- Pictures of a board that was deleted for good are only marked; the file is removed later, and only if no board
-- refers to it by then (an upload, an undo or a saved copy may still need it).
CREATE TABLE board_image_marks (
    name      TEXT PRIMARY KEY,
    marked_at TEXT NOT NULL
);
