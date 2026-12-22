-- Reverts 0039 (every scratch pad is lost: export or back up first).
DROP INDEX IF EXISTS ix_scratch_state;
DROP TABLE IF EXISTS scratch_pads;
