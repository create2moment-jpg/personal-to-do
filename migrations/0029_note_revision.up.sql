-- A revision counter on every note, bumped by each content/metadata save (and by a
-- rename that rewrites links in other notes). Saves send the revision they were based
-- on; a stale save is refused (409) instead of silently overwriting newer text.
ALTER TABLE notes ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
