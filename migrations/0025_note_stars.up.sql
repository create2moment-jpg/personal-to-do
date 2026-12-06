-- Starred notes (B-041): pinned to the top of the notes list.
ALTER TABLE notes ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;
