-- Reverts 0027. Refused while any board has tables: delete them in the app
-- first (they would be lost).
CREATE TEMP TABLE _board_tables_must_be_deleted_first (n INTEGER CHECK (n = 0));
INSERT INTO _board_tables_must_be_deleted_first
    SELECT count(*) FROM board_items WHERE kind = 'table';
DROP TABLE _board_tables_must_be_deleted_first;
CREATE TABLE board_items_old (
    id          TEXT NOT NULL,
    board_id    TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    kind        TEXT NOT NULL
                CHECK (kind IN ('sticky', 'text', 'shape', 'frame', 'connector', 'card',
                                'drawing', 'image', 'comment')),
    x           REAL NOT NULL DEFAULT 0,
    y           REAL NOT NULL DEFAULT 0,
    w           REAL NOT NULL DEFAULT 0,
    h           REAL NOT NULL DEFAULT 0,
    z           REAL NOT NULL DEFAULT 0,
    text        TEXT NOT NULL DEFAULT '',   -- drawing: path points; image: stored file name; comment: the note
    color       TEXT,
    style       TEXT NOT NULL DEFAULT '{}',
    ref_type    TEXT CHECK (ref_type IN ('task', 'note')),
    ref_id      TEXT,
    from_id     TEXT,
    to_id       TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (board_id, id)
);
INSERT INTO board_items_old SELECT * FROM board_items;
DROP INDEX IF EXISTS ix_board_items_ref;
DROP TABLE board_items;
ALTER TABLE board_items_old RENAME TO board_items;
CREATE INDEX ix_board_items_ref ON board_items (ref_type, ref_id);

DELETE FROM search_index WHERE entity_type = 'board';
INSERT INTO search_index (entity_type, entity_id, title, body)
SELECT 'board', b.id, b.title,
       CASE WHEN b.locked = 1 THEN '' ELSE
       COALESCE((SELECT group_concat(i.text, ' ') FROM board_items i
                 WHERE i.board_id = b.id
                   AND i.kind IN ('sticky', 'text', 'shape', 'frame', 'connector', 'comment')), '') END
FROM boards b;
