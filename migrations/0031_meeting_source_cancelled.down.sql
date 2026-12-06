-- Reverts 0031: single imported events get their start time back in the key.
UPDATE meetings
   SET external_key = external_key || '|' || start_at
 WHERE source = 'ics' AND series_key IS NULL AND external_key IS NOT NULL AND instr(external_key, '|') = 0;
ALTER TABLE meetings DROP COLUMN source_cancelled;
