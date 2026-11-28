ALTER TABLE players ADD COLUMN born TEXT;
ALTER TABLE players ADD COLUMN locked INTEGER;

INSERT INTO settings (key, value) VALUES ('ages', '{"min":{"*":13},"adult":{"*":18,"KR":19}}');

CREATE TABLE linked_ids (
  hash TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);

CREATE TABLE kept_ids (
  player TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (player, hash)
);
INSERT INTO kept_ids (player, hash) SELECT player, hash FROM kept WHERE hash IS NOT NULL;
ALTER TABLE kept DROP COLUMN hash;
