-- A meeting the calendar file marked STATUS:CANCELLED (or dropped) while you had notes,
-- people or a rating on it: kept and shown as cancelled instead of being hidden or deleted.
ALTER TABLE meetings ADD COLUMN source_cancelled INTEGER NOT NULL DEFAULT 0;

-- Imported single events are now identified by UID alone (so a moved meeting updates in
-- place). Recurring occurrences keep UID|original-start.
UPDATE meetings
   SET external_key = substr(external_key, 1, instr(external_key, '|') - 1)
 WHERE source = 'ics' AND series_key IS NULL AND instr(external_key, '|') > 0
   AND (SELECT COUNT(*) FROM meetings o
         WHERE o.source = 'ics' AND o.series_key IS NULL
           AND (o.external_key = substr(meetings.external_key, 1, instr(meetings.external_key, '|') - 1)
                OR o.external_key LIKE substr(meetings.external_key, 1, instr(meetings.external_key, '|') - 1) || '|%')) = 1;
