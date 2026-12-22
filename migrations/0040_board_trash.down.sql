-- Reverts 0040. Refused while any board is in the trash: delete them for good in the app first
-- (they would be lost).
CREATE TEMP TABLE _board_trash_must_be_empty_first (n INTEGER CHECK (n = 0));
INSERT INTO _board_trash_must_be_empty_first SELECT count(*) FROM boards WHERE deleted_at IS NOT NULL;
DROP TABLE _board_trash_must_be_empty_first;
DROP TABLE IF EXISTS board_image_marks;
DROP INDEX IF EXISTS ix_boards_deleted;
ALTER TABLE boards DROP COLUMN deleted_at;
