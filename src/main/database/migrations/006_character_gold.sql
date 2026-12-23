-- 006_character_gold.sql
-- 角色背包金币：角色页展示、计入合计开关、最近更新时间。
-- 只增不改：001~005 保持原样。

ALTER TABLE characters ADD COLUMN gold INTEGER NOT NULL DEFAULT 0;
ALTER TABLE characters ADD COLUMN gold_included INTEGER NOT NULL DEFAULT 1;
ALTER TABLE characters ADD COLUMN gold_updated_at TEXT;