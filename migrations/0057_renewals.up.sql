-- 0057 Renewals (B-204): subscriptions, passwords and papers with the day they run out.
-- Names and days only: a password itself belongs in the vault. Removing only marks a row.
CREATE TABLE renewals (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('subscription', 'password', 'licence', 'document', 'other')),
    due_on        TEXT NOT NULL,
    month_day     INTEGER NOT NULL CHECK (month_day BETWEEN 1 AND 31),
    every_months  INTEGER NOT NULL DEFAULT 0 CHECK (every_months BETWEEN 0 AND 120),
    remind_days   INTEGER NOT NULL DEFAULT 14 CHECK (remind_days BETWEEN 0 AND 365),
    cost          TEXT NOT NULL DEFAULT '',
    note          TEXT NOT NULL DEFAULT '',
    renewed_on    TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    removed_at    TEXT
);
CREATE INDEX ix_renewals_due ON renewals (due_on) WHERE removed_at IS NULL;
