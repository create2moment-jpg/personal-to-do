-- Password lock for notes and boards (R-030). Locked content is encrypted
-- (AES-256-GCM) with a random data key; the data key is stored only wrapped
-- by a key derived from the password (scrypt) and by a recovery key.
CREATE TABLE lock_keys (
    id               INTEGER PRIMARY KEY CHECK (id = 1),
    kdf              TEXT NOT NULL,     -- JSON: {"n":..,"r":..,"p":..}
    salt             BLOB NOT NULL,
    wrapped          BLOB NOT NULL,     -- data key wrapped by the password key
    recovery_salt    BLOB NOT NULL,
    recovery_wrapped BLOB NOT NULL,     -- data key wrapped by the recovery key
    idle_minutes     INTEGER NOT NULL DEFAULT 10,
    created_at       TEXT NOT NULL,
    changed_at       TEXT NOT NULL
);

ALTER TABLE notes ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE boards ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;

-- Search never sees a locked note's body (only its title).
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
