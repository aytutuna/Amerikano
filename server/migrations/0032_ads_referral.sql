CREATE TABLE ad_nonce (
  nonce TEXT PRIMARY KEY,
  player TEXT NOT NULL,
  kind TEXT NOT NULL,
  day INTEGER NOT NULL,
  exp INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  tx TEXT UNIQUE,
  at INTEGER NOT NULL
);
CREATE INDEX ad_nonce_player ON ad_nonce (player, day, kind);

ALTER TABLE players ADD COLUMN invite TEXT;
CREATE UNIQUE INDEX players_invite ON players (invite);
-- invites that paid their inviter; a deleted invitee leaves it standing, so the cap cannot be reopened
ALTER TABLE players ADD COLUMN ref_paid INTEGER NOT NULL DEFAULT 0;
CREATE INDEX players_ref ON players (ref_paid) WHERE ref_paid > 0;

CREATE TABLE referral (
  invitee TEXT PRIMARY KEY,
  inviter TEXT NOT NULL,
  at INTEGER NOT NULL,
  state TEXT NOT NULL,
  paid_at INTEGER,
  out_paid INTEGER NOT NULL DEFAULT 0,
  base_m INTEGER NOT NULL DEFAULT 0,
  base_d INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX referral_inviter ON referral (inviter, state);

CREATE TABLE sign_trace (
  player TEXT NOT NULL,
  inst TEXT,
  net TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX sign_trace_player ON sign_trace (player);
CREATE INDEX sign_trace_inst ON sign_trace (inst);
CREATE INDEX sign_trace_net ON sign_trace (net);

INSERT OR IGNORE INTO settings (key, value) VALUES ('ads', '0');
