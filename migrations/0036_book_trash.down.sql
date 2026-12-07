-- Reverts 0036 (pages still in the trash are gone for good).
DROP INDEX IF EXISTS ix_book_trash_deleted;
DROP TABLE IF EXISTS book_trash;
