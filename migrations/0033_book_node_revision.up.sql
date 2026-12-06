-- A revision counter on every Prompt Book node, bumped by each save of a page (text, title, rating,
-- an accepted or restored version). Saves send the revision they were based on; a stale save is
-- refused (409) instead of silently overwriting what another tab wrote (same rule as notes, 0029).
ALTER TABLE book_nodes ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
