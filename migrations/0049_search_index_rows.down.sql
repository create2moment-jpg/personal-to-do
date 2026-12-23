-- The triggers look the old row up in the index itself again.
DROP TRIGGER book_pages_ad;
DROP TRIGGER book_pages_ai;
DROP TRIGGER book_pages_au;
DROP TRIGGER chunks_ad;
DROP TRIGGER chunks_ai;
DROP TRIGGER notes_ad;
DROP TRIGGER notes_ai;
DROP TRIGGER notes_au;
DROP TRIGGER tasks_ad;
DROP TRIGGER tasks_ai;
DROP TRIGGER tasks_au;
DROP TRIGGER tasks_trash;
DROP TRIGGER tasks_untrash;
DROP VIEW search_index_entries;
DROP TABLE search_index_rows;
CREATE TRIGGER book_pages_ad AFTER DELETE ON book_nodes WHEN old.kind = 'page' BEGIN
    DELETE FROM search_index WHERE entity_type = 'page' AND entity_id = old.id;
END;
CREATE TRIGGER book_pages_ai AFTER INSERT ON book_nodes WHEN new.kind = 'page' BEGIN
    INSERT INTO search_index (entity_type, entity_id, title, body) VALUES ('page', new.id, new.title, new.body);
END;
CREATE TRIGGER book_pages_au AFTER UPDATE OF title, body ON book_nodes WHEN new.kind = 'page' BEGIN
    DELETE FROM search_index WHERE entity_type = 'page' AND entity_id = old.id;
    INSERT INTO search_index (entity_type, entity_id, title, body) VALUES ('page', new.id, new.title, new.body);
END;
CREATE TRIGGER chunks_ad AFTER DELETE ON document_chunks BEGIN
    DELETE FROM search_index WHERE entity_type = 'chunk' AND entity_id = old.id;
END;
CREATE TRIGGER chunks_ai AFTER INSERT ON document_chunks BEGIN
    INSERT INTO search_index (entity_type, entity_id, title, body)
    VALUES ('chunk', new.id, coalesce(new.section, ''), new.text);
END;
CREATE TRIGGER notes_ad AFTER DELETE ON notes BEGIN
    DELETE FROM search_index WHERE entity_type = 'note' AND entity_id = old.id;
END;
CREATE TRIGGER notes_ai AFTER INSERT ON notes BEGIN
    INSERT INTO search_index (entity_type, entity_id, title, body)
    VALUES ('note', new.id, new.title, CASE WHEN new.locked = 1 THEN '' ELSE 
        replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(new.body,
            '<span style="display: block; text-align: center">', ''),
            '<span style="display: block; text-align: right">', ''),
            '<span style="display: block; text-align: justify">', ''),
            '<span style="font-family: serif">', ''),
            '<span style="font-family: monospace">', ''),
            '<span style="font-family: cursive">', ''),
            '<span style="font-size: 0.85em">', ''),
            '<span style="font-size: 1.25em">', ''),
            '<span style="font-size: 1.5em">', ''),
            '<span style="font-size: 2em">', ''),
            '<span style="color: gray">', ''),
            '<span style="color: crimson">', ''),
            '<span style="color: chocolate">', ''),
            '<span style="color: darkgoldenrod">', ''),
            '<span style="color: seagreen">', ''),
            '<span style="color: darkcyan">', ''),
            '<span style="color: royalblue">', ''),
            '<span style="color: mediumorchid">', ''),
            '<span style="color: deeppink">', ''),
            '<u>', ''),
            '</u>', ''),
            '</span>', '')
         END);
END;
CREATE TRIGGER notes_au AFTER UPDATE OF title, body, locked ON notes BEGIN
    DELETE FROM search_index WHERE entity_type = 'note' AND entity_id = old.id;
    INSERT INTO search_index (entity_type, entity_id, title, body)
    VALUES ('note', new.id, new.title, CASE WHEN new.locked = 1 THEN '' ELSE 
        replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(new.body,
            '<span style="display: block; text-align: center">', ''),
            '<span style="display: block; text-align: right">', ''),
            '<span style="display: block; text-align: justify">', ''),
            '<span style="font-family: serif">', ''),
            '<span style="font-family: monospace">', ''),
            '<span style="font-family: cursive">', ''),
            '<span style="font-size: 0.85em">', ''),
            '<span style="font-size: 1.25em">', ''),
            '<span style="font-size: 1.5em">', ''),
            '<span style="font-size: 2em">', ''),
            '<span style="color: gray">', ''),
            '<span style="color: crimson">', ''),
            '<span style="color: chocolate">', ''),
            '<span style="color: darkgoldenrod">', ''),
            '<span style="color: seagreen">', ''),
            '<span style="color: darkcyan">', ''),
            '<span style="color: royalblue">', ''),
            '<span style="color: mediumorchid">', ''),
            '<span style="color: deeppink">', ''),
            '<u>', ''),
            '</u>', ''),
            '</span>', '')
         END);
END;
CREATE TRIGGER tasks_ad AFTER DELETE ON tasks BEGIN
    DELETE FROM search_index WHERE entity_type = 'task' AND entity_id = old.id;
END;
CREATE TRIGGER tasks_ai AFTER INSERT ON tasks BEGIN
    INSERT INTO search_index (entity_type, entity_id, title, body)
    VALUES ('task', new.id, new.title, new.description || ' ' || new.notes);
END;
CREATE TRIGGER tasks_au AFTER UPDATE OF title, description, notes ON tasks WHEN new.deleted_at IS NULL BEGIN
    DELETE FROM search_index WHERE entity_type = 'task' AND entity_id = old.id;
    INSERT INTO search_index (entity_type, entity_id, title, body)
    VALUES ('task', new.id, new.title, new.description || ' ' || new.notes);
END;
CREATE TRIGGER tasks_trash AFTER UPDATE OF deleted_at ON tasks
WHEN new.deleted_at IS NOT NULL AND old.deleted_at IS NULL BEGIN
    DELETE FROM search_index WHERE entity_type = 'task' AND entity_id = old.id;
END;
CREATE TRIGGER tasks_untrash AFTER UPDATE OF deleted_at ON tasks
WHEN new.deleted_at IS NULL AND old.deleted_at IS NOT NULL BEGIN
    INSERT INTO search_index (entity_type, entity_id, title, body)
    VALUES ('task', new.id, new.title, new.description || ' ' || new.notes);
END;
