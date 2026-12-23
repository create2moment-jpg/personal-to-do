-- Earlier versions of a board (B-158): each one the whole board, compressed. ``content``, ``name``
-- and ``changes`` are encrypted while the board is locked (``sealed``).
CREATE TABLE board_versions (
    board_id      TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    number        INTEGER NOT NULL,
    made_at       TEXT NOT NULL,
    reason        TEXT NOT NULL,             -- why it was kept
    name          TEXT NOT NULL DEFAULT '',  -- '' when the app kept it by itself
    changes       TEXT NOT NULL DEFAULT '',  -- what is different from the version before, in words
    items         INTEGER NOT NULL,
    board_version INTEGER NOT NULL,          -- boards.version at that moment
    sealed        INTEGER NOT NULL DEFAULT 0,
    content       BLOB NOT NULL,             -- the items as JSON, compressed with zlib
    PRIMARY KEY (board_id, number)
);
-- The pictures in it (nothing can look into ``content``): they are in use. On a locked board the
-- hidden names, as in board_items.
CREATE TABLE board_version_pictures (
    board_id TEXT NOT NULL,
    number   INTEGER NOT NULL,
    name     TEXT NOT NULL,
    PRIMARY KEY (board_id, number, name),
    FOREIGN KEY (board_id, number) REFERENCES board_versions (board_id, number) ON DELETE CASCADE
);
CREATE INDEX ix_board_version_pictures_name ON board_version_pictures (name);
