-- Reverts 0039 (boards still in the trash are removed for good, with their items).
DELETE FROM board_items WHERE board_id IN (SELECT id FROM boards WHERE deleted_at IS NOT NULL);
DELETE FROM boards WHERE deleted_at IS NOT NULL;
DROP INDEX IF EXISTS ix_boards_deleted;
ALTER TABLE boards DROP COLUMN deleted_at;
