-- Reverts 0034.
ALTER TABLE notes DROP COLUMN inline_tags;
ALTER TABLE note_versions DROP COLUMN reason;
