-- Search holds the text of a note as it is written again.
DROP TRIGGER notes_ai;
DROP TRIGGER notes_au;
CREATE TRIGGER notes_ai AFTER INSERT ON notes BEGIN
    INSERT INTO search_index (entity_type, entity_id, title, body)
    VALUES ('note', new.id, new.title, CASE WHEN new.locked = 1 THEN '' ELSE new.body END);
END;
CREATE TRIGGER notes_au AFTER UPDATE OF title, body, locked ON notes BEGIN
    DELETE FROM search_index WHERE entity_type = 'note' AND entity_id = old.id;
    INSERT INTO search_index (entity_type, entity_id, title, body)
    VALUES ('note', new.id, new.title, CASE WHEN new.locked = 1 THEN '' ELSE new.body END);
END;
