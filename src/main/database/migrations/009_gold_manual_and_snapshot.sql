-- 009_gold_manual_and_snapshot.sql
-- 背包金币：区分手动值与自动快照，并记录快照来源时间（茗伊角色统计里的时间，不是同步时刻）。

ALTER TABLE characters ADD COLUMN gold_manual INTEGER NOT NULL DEFAULT 0;
ALTER TABLE characters ADD COLUMN gold_snapshot_at TEXT;