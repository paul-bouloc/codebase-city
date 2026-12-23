-- What the gallery shows of a result without reading it: its languages and
-- a small map, as JSON text, worked out when it is stored. Missing for a
-- result stored before, until the gallery first asks for it; empty when it
-- could not be worked out.
ALTER TABLE results ADD COLUMN thumbnail TEXT;
