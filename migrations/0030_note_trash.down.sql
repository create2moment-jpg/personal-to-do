-- Reverts 0030 (notes still in the trash are gone for good).
DROP INDEX IF EXISTS ix_note_trash_deleted;
DROP TABLE IF EXISTS note_trash;
