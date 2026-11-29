ALTER TABLE players ADD COLUMN seen INTEGER;

CREATE TABLE stats_country (
  day INTEGER NOT NULL,
  country TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, country)
);
