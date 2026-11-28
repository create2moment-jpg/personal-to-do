-- Reverts 0024. Refused while anything is locked: remove the locks in the app
-- first (locked content is encrypted and would be unreadable afterwards).
CREATE TEMP TABLE _locked_content_must_be_unlocked_first (n INTEGER CHECK (n = 0));
INSERT INTO _locked_content_must_be_unlocked_first
    SELECT (SELECT count(*) FROM notes WHERE locked = 1) + (SELECT count(*) FROM boards WHERE locked = 1);
DROP TABLE _locked_content_must_be_unlocked_first;
DROP TRIGGER notes_ai;
DROP TRIGGER notes_au;
CREATE TRIGGER notes_ai AFTER INSERT ON notes BEGIN
    INSERT INTO search_index (entity_type, entity_id, title, body)
    VALUES ('note', new.id, new.title, new.body);
END;
CREATE TRIGGER notes_au AFTER UPDATE OF title, body ON notes BEGIN
    DELETE FROM search_index WHERE entity_type = 'note' AND entity_id = old.id;
    INSERT INTO search_index (entity_type, entity_id, title, body)
    VALUES ('note', new.id, new.title, new.body);
END;
ALTER TABLE boards DROP COLUMN locked;
ALTER TABLE notes DROP COLUMN locked;
DROP TABLE lock_keys;
