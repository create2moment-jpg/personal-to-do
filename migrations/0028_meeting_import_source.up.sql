-- Which calendar file a meeting was imported from, so a later import only ever
-- considers removing meetings that came from the same source (never others).
ALTER TABLE meetings ADD COLUMN import_source TEXT;
