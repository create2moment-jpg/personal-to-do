-- The name the links in some notes still have, after a rename they could not follow (B-157).
ALTER TABLE boards ADD COLUMN links_name TEXT;
