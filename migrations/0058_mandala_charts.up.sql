-- 0058 Mandala charts (B-206): a topic, eight parts of it, and eight details for each part.
-- A part is stored once (place '3') and shown twice: beside the topic and in the middle of its own
-- box. The topic is place '0', a detail '3.5'. Removing only marks a chart.
CREATE TABLE mandala_charts (
    id          TEXT PRIMARY KEY,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    removed_at  TEXT
);
CREATE TABLE mandala_cells (
    chart_id  TEXT NOT NULL REFERENCES mandala_charts (id) ON DELETE CASCADE,
    place     TEXT NOT NULL CHECK (place = '0' OR place GLOB '[1-8]' OR place GLOB '[1-8].[1-8]'),
    text      TEXT NOT NULL DEFAULT '',
    task_id   TEXT,
    PRIMARY KEY (chart_id, place)
) WITHOUT ROWID;
