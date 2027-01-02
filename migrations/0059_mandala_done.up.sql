-- 0059 A step of a mandala chart can be ticked by itself (B-208). NULL: not ticked here, so it is as
-- its task is (a deleted one too, as it was then), or not done when it has none.
ALTER TABLE mandala_cells ADD COLUMN done INTEGER CHECK (done IN (0, 1));
