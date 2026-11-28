-- 0023 Scheduled workflows (B-036, propose-only): when to prepare a proposal.
CREATE TABLE workflow_schedules (
    workflow     TEXT PRIMARY KEY,
    enabled      INTEGER NOT NULL DEFAULT 0,
    weekday      INTEGER NOT NULL DEFAULT 0 CHECK (weekday BETWEEN 0 AND 6),  -- Mon = 0
    at_time      TEXT NOT NULL DEFAULT '08:30',
    last_run_on  TEXT                                    -- local date of the last scheduled run
);
