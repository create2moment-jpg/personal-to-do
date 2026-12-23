-- Boards stay; their stars and folders are forgotten, and templates become ordinary boards.
ALTER TABLE boards DROP COLUMN area_id;
ALTER TABLE boards DROP COLUMN project_id;
ALTER TABLE boards DROP COLUMN is_template;
ALTER TABLE boards DROP COLUMN starred;
