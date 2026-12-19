-- 005_chat_sources.sql
-- P1-6/P1-7：聊天记录记账的来源消息留档。
--
-- 场次详情页要能回答「这个数字是从哪条聊天消息来的」：
-- 收口时把触发记账的几条原文（结算提示、到账、本角色购买、副本名）跟着场次存下来。
-- 只存系统/第一人称确认过的消息（`你获得` / `你花费` / `分配模式` / `发工资` 等），
-- 脱敏后的他人频道不落库、不展示。
-- 只增不改：001~004 保持原样。

CREATE TABLE IF NOT EXISTS raid_chat_sources (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  raid_id     INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('settle', 'income', 'purchase', 'dungeon')),
  occurred_at DATETIME,
  text        TEXT NOT NULL,
  FOREIGN KEY (raid_id) REFERENCES raids (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chat_sources_raid ON raid_chat_sources (raid_id, occurred_at);