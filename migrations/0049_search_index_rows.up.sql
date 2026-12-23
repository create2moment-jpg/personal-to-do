-- Where the row of each task, note, page, board and piece of a document is in the search index
-- (B-094). The index cannot look a row up by its id, so every save read the whole index to find the
-- old row. Everything that writes to the index goes through the view `search_index_entries`:
-- INSERT puts an entry in place of the one before, DELETE takes it out.
CREATE TABLE search_index_rows (
    entity_type TEXT NOT NULL,
    entity_id   TEXT NOT NULL,
    entry       INTEGER NOT NULL,
    PRIMARY KEY (entity_type, entity_id)
) WITHOUT ROWID;
INSERT INTO search_index_rows (entity_type, entity_id, entry)
    SELECT entity_type, entity_id, max(rowid) FROM search_index GROUP BY entity_type, entity_id;
-- an older row of the same thing would never be found again
DELETE FROM search_index WHERE rowid NOT IN (SELECT entry FROM search_index_rows);
CREATE VIEW search_index_entries AS
    SELECT entity_type, entity_id, '' AS title, '' AS body FROM search_index_rows;
CREATE TRIGGER search_index_entries_put INSTEAD OF INSERT ON search_index_entries BEGIN
    DELETE FROM search_index WHERE rowid = (SELECT entry FROM search_index_rows
        WHERE entity_type = new.entity_type AND entity_id = new.entity_id);
    DELETE FROM search_index_rows WHERE entity_type = new.entity_type AND entity_id = new.entity_id;
    INSERT INTO search_index (entity_type, entity_id, title, body)
        VALUES (new.entity_type, new.entity_id, new.title, new.body);
    INSERT INTO search_index_rows (entity_type, entity_id, entry)
        VALUES (new.entity_type, new.entity_id, last_insert_rowid());
END;
CREATE TRIGGER search_index_entries_out INSTEAD OF DELETE ON search_index_entries BEGIN
    DELETE FROM search_index WHERE rowid = (SELECT entry FROM search_index_rows
        WHERE entity_type = old.entity_type AND entity_id = old.entity_id);
    DELETE FROM search_index_rows WHERE entity_type = old.entity_type AND entity_id = old.entity_id;
END;
-- The triggers as before, only through the view.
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
CREATE TRIGGER book_pages_ad AFTER DELETE ON book_nodes WHEN old.kind = 'page' BEGIN
    DELETE FROM search_index_entries WHERE entity_type = 'page' AND entity_id = old.id;
END;
CREATE TRIGGER book_pages_ai AFTER INSERT ON book_nodes WHEN new.kind = 'page' BEGIN
    INSERT INTO search_index_entries (entity_type, entity_id, title, body) VALUES ('page', new.id, new.title, new.body);
END;
CREATE TRIGGER book_pages_au AFTER UPDATE OF title, body ON book_nodes WHEN new.kind = 'page' BEGIN
    INSERT INTO search_index_entries (entity_type, entity_id, title, body) VALUES ('page', new.id, new.title, new.body);
END;
CREATE TRIGGER chunks_ad AFTER DELETE ON document_chunks BEGIN
    DELETE FROM search_index_entries WHERE entity_type = 'chunk' AND entity_id = old.id;
END;
CREATE TRIGGER chunks_ai AFTER INSERT ON document_chunks BEGIN
    INSERT INTO search_index_entries (entity_type, entity_id, title, body)
    VALUES ('chunk', new.id, coalesce(new.section, ''), new.text);
END;
CREATE TRIGGER notes_ad AFTER DELETE ON notes BEGIN
    DELETE FROM search_index_entries WHERE entity_type = 'note' AND entity_id = old.id;
END;
CREATE TRIGGER notes_ai AFTER INSERT ON notes BEGIN
    INSERT INTO search_index_entries (entity_type, entity_id, title, body)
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
    INSERT INTO search_index_entries (entity_type, entity_id, title, body)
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
    DELETE FROM search_index_entries WHERE entity_type = 'task' AND entity_id = old.id;
END;
CREATE TRIGGER tasks_ai AFTER INSERT ON tasks BEGIN
    INSERT INTO search_index_entries (entity_type, entity_id, title, body)
    VALUES ('task', new.id, new.title, new.description || ' ' || new.notes);
END;
CREATE TRIGGER tasks_au AFTER UPDATE OF title, description, notes ON tasks WHEN new.deleted_at IS NULL BEGIN
    INSERT INTO search_index_entries (entity_type, entity_id, title, body)
    VALUES ('task', new.id, new.title, new.description || ' ' || new.notes);
END;
CREATE TRIGGER tasks_trash AFTER UPDATE OF deleted_at ON tasks
WHEN new.deleted_at IS NOT NULL AND old.deleted_at IS NULL BEGIN
    DELETE FROM search_index_entries WHERE entity_type = 'task' AND entity_id = old.id;
END;
CREATE TRIGGER tasks_untrash AFTER UPDATE OF deleted_at ON tasks
WHEN new.deleted_at IS NULL AND old.deleted_at IS NOT NULL BEGIN
    INSERT INTO search_index_entries (entity_type, entity_id, title, body)
    VALUES ('task', new.id, new.title, new.description || ' ' || new.notes);
END;
