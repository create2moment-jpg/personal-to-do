-- 0037 Roadmap levels: every task has a kind (initiative > epic > story > task). Hierarchy rules are advisory
-- and checked in the domain; the column only guarantees the four known values. Existing tasks all become 'task'.
ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'task' CHECK (kind IN ('initiative', 'epic', 'story', 'task'));
