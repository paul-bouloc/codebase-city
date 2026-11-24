-- Someone other than its launcher asked for this analysis and follows it:
-- its launcher can no longer cancel it.
ALTER TABLE analyses ADD COLUMN joined BOOLEAN NOT NULL DEFAULT false;
