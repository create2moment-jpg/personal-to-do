-- People linked to a whole series (a recurring 1:1 with Priya): a JSON list of person ids,
-- applied to every occurrence now and to occurrences a later import adds.
ALTER TABLE meeting_series ADD COLUMN people TEXT NOT NULL DEFAULT '[]';
