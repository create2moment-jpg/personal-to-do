-- Formatted text in notes (B-102): search holds the words, not the tags around them, so a
-- search for "color" does not find every note with a coloured word. The tags are the fixed list of
-- packages/ppos/domain/text_format.py (a test compares them). No note is changed; what is in the
-- index already stays until its note is saved again.
DROP TRIGGER notes_ai;
DROP TRIGGER notes_au;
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
