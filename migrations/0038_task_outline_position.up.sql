-- 0038 The roadmap outline keeps its own sibling order. Until now it shared `position` with the Today /
-- Week / Backlog columns, so dragging a card in a column reshuffled the outline and the other way round.
-- `outline_position` is the order among the items that share a parent. Existing items start in the order
-- they already had (position, then age), numbered 1, 2, 3 ... within each parent.
ALTER TABLE tasks ADD COLUMN outline_position REAL NOT NULL DEFAULT 0;
UPDATE tasks SET outline_position = (
  SELECT count(*) FROM tasks s
  WHERE s.parent_id IS tasks.parent_id
    AND (s.position < tasks.position
         OR (s.position = tasks.position
             AND (s.created_at < tasks.created_at
                  OR (s.created_at = tasks.created_at AND s.id <= tasks.id))))
);
