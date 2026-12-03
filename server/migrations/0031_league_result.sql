-- what the weekly close recorded for each ranked person: place, how many rows were ranked in the list, and the tier change (-1, 0, 1)
ALTER TABLE league_member ADD COLUMN rank INTEGER;
ALTER TABLE league_member ADD COLUMN size INTEGER;
ALTER TABLE league_member ADD COLUMN move INTEGER;
