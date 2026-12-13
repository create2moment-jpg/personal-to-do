-- Reverts 0037 (initiatives, epics and stories become plain tasks; their nesting stays).
ALTER TABLE tasks DROP COLUMN kind;
