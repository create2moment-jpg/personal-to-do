DROP TABLE upgrade_steps;
DROP TABLE note_points;
-- Search holds the whole text again, the characters of task links included (the trigger of 0043
-- writes these rows; no note changes).
UPDATE notes SET body = body WHERE locked = 0 AND instr(body, '](#/task/') > 0;
