ALTER TABLE players ADD COLUMN state TEXT;
ALTER TABLE players ADD COLUMN debt INTEGER NOT NULL DEFAULT 0 CHECK (debt >= 0);
ALTER TABLE players ADD COLUMN refunds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN signal TEXT;
ALTER TABLE players ADD COLUMN signal_at INTEGER;
ALTER TABLE players ADD COLUMN signal_src TEXT;
ALTER TABLE players ADD COLUMN born_moved INTEGER;
ALTER TABLE players ADD COLUMN fresh INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN fresh_until INTEGER;
ALTER TABLE players ADD COLUMN pass_until INTEGER;

ALTER TABLE purchases ADD COLUMN kind TEXT;
ALTER TABLE purchases ADD COLUMN chips INTEGER;
ALTER TABLE purchases ADD COLUMN store TEXT;
ALTER TABLE purchases ADD COLUMN orig TEXT;
ALTER TABLE purchases ADD COLUMN agreed INTEGER;
UPDATE purchases SET kind = CASE WHEN product = 'com.aytutuna.amerikano.vip.monthly' THEN 'vip' ELSE 'tokens' END;

ALTER TABLE chip_log ADD COLUMN env TEXT;
ALTER TABLE flags ADD COLUMN note TEXT;

CREATE TABLE shop_ok (
  player TEXT NOT NULL,
  product TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX shop_ok_player ON shop_ok (player, product, at);

CREATE TABLE vip_drops (
  day INTEGER NOT NULL,
  sub TEXT NOT NULL,
  player TEXT NOT NULL,
  UNIQUE (day, sub),
  UNIQUE (day, player)
);

CREATE TABLE money_ids (
  hash TEXT PRIMARY KEY,
  refunds INTEGER NOT NULL,
  debt INTEGER NOT NULL,
  until INTEGER NOT NULL
);

CREATE TABLE gone_tx (
  tx TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  chips INTEGER NOT NULL,
  until INTEGER NOT NULL,
  partners TEXT
);

UPDATE settings SET value = CASE WHEN value = '' THEN 'US-WA,US-KY' ELSE value || ',US-WA,US-KY' END WHERE key = 'chipsoff' AND value NOT LIKE '%US-WA%';
INSERT OR IGNORE INTO settings (key, value) VALUES ('pass', '0');
