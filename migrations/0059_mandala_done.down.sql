-- Reverts 0059. Which steps were ticked without being a task is forgotten.
ALTER TABLE mandala_cells DROP COLUMN done;
