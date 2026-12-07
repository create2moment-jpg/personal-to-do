-- Why a note version was kept (autosave, a deliberate save, before an AI rewrite, before a restore, before a raw block was
-- deleted…): History shows it next to each version. Empty for versions made before this column existed.
ALTER TABLE note_versions ADD COLUMN reason TEXT NOT NULL DEFAULT '';

-- #tags written in a note's text, kept next to the tags the note carries so lists and counts find them (JSON array;
-- NULL = not worked out yet, filled in the first time notes are listed).
ALTER TABLE notes ADD COLUMN inline_tags TEXT;
