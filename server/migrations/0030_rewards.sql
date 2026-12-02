ALTER TABLE players ADD COLUMN pub_matches INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN cups INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN pub_wins INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN hands INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN win_run INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN play_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN play_day INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN title TEXT;
ALTER TABLE players ADD COLUMN dshift INTEGER NOT NULL DEFAULT 0;

CREATE TABLE ev_done (ref TEXT PRIMARY KEY, at INTEGER NOT NULL);

CREATE TABLE mission (
  player TEXT NOT NULL,
  day INTEGER NOT NULL,
  slot TEXT NOT NULL,
  key TEXT NOT NULL,
  need INTEGER NOT NULL,
  have INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (player, day, slot)
);

CREATE TABLE wheel (
  player TEXT NOT NULL,
  day INTEGER NOT NULL,
  src TEXT NOT NULL,
  slot INTEGER NOT NULL,
  kind TEXT NOT NULL,
  prize INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (player, day, src)
);

CREATE TABLE wheel_ad (
  player TEXT NOT NULL,
  day INTEGER NOT NULL,
  at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (player, day)
);

CREATE TABLE ach (
  player TEXT NOT NULL,
  key TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (player, key)
);

CREATE TABLE pass_xp (
  player TEXT NOT NULL,
  season INTEGER NOT NULL,
  xp INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (player, season)
);

CREATE TABLE pass_seat (
  player TEXT NOT NULL,
  season INTEGER NOT NULL,
  src TEXT NOT NULL,
  PRIMARY KEY (player, season)
);

CREATE TABLE pass_claim (
  player TEXT NOT NULL,
  season INTEGER NOT NULL,
  track TEXT NOT NULL,
  tier INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (player, season, track, tier)
);
CREATE INDEX pass_claim_season ON pass_claim (player, season);

CREATE TABLE league_group (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week INTEGER NOT NULL,
  tier INTEGER NOT NULL,
  cap INTEGER NOT NULL,
  humans INTEGER NOT NULL DEFAULT 0,
  closed INTEGER NOT NULL DEFAULT 0,
  test INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX league_group_open ON league_group (week, tier, closed, test);

CREATE TABLE league_member (
  group_id INTEGER NOT NULL,
  week INTEGER NOT NULL,
  who TEXT NOT NULL,
  fake INTEGER NOT NULL DEFAULT 0,
  xp INTEGER NOT NULL DEFAULT 0,
  matches INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, who)
);
CREATE UNIQUE INDEX league_member_week ON league_member (week, who);
CREATE INDEX league_member_group ON league_member (group_id);

CREATE TABLE league_player (
  player TEXT PRIMARY KEY,
  tier INTEGER NOT NULL DEFAULT 0,
  last_week INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE league_badge (
  who TEXT NOT NULL,
  week INTEGER NOT NULL,
  tier INTEGER NOT NULL,
  place INTEGER NOT NULL,
  PRIMARY KEY (who, week)
);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('wheel', '1'), ('missions', '1'), ('ach', '1'), ('leagues', '1'), ('monthly', '1'),
  ('leaguefake', ''), ('rewardtest', '0'), ('wheelpick', '');
