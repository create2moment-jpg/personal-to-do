-- 0048 Boards home: starred boards, boards saved as templates, and where a board is filed
-- (a project or an area folder, the same ones notes use). A project or area that is gone
-- simply leaves its boards unfiled, so there are no foreign keys: an Undo brings them back.
ALTER TABLE boards ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;
ALTER TABLE boards ADD COLUMN is_template INTEGER NOT NULL DEFAULT 0;
ALTER TABLE boards ADD COLUMN project_id TEXT;
ALTER TABLE boards ADD COLUMN area_id TEXT;
