-- A stable occurrence anchor for repeating tasks: the date the repeat rule itself produced. Moving a
-- routine (roll-over, "Move all to today", a drag) changes where it is planned, never this, so the next
-- occurrence keeps the rule's cadence and biweekly phase. Existing open routines start from the day
-- they are planned for (or are due).
ALTER TABLE tasks ADD COLUMN repeat_anchor TEXT;
UPDATE tasks SET repeat_anchor = COALESCE(scheduled_date, due_date)
  WHERE recurrence IS NOT NULL AND recurrence <> '' AND status <> 'done';
