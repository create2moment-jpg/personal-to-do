-- Reverts 0038 (the outline goes back to sharing `position` with the planning columns).
ALTER TABLE tasks DROP COLUMN outline_position;
