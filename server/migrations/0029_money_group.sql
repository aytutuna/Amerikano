ALTER TABLE money_ids ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
CREATE INDEX money_ids_grp ON money_ids (grp);
ALTER TABLE vip_drops ADD COLUMN back TEXT;
