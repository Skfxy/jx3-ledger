-- 007_deleted_raids.sql
-- 用户手动删除账目后的墓碑记录。
--
-- 聊天记账启动时会回看最近 3 天聊天记录补账；如果删掉的自动账目不留墓碑，
-- 重启后同一条结算消息会被重新识别并再次建账（还会把已删角色重新建出来）。
-- 墓碑只存去重所需的最小信息，不存账目内容。

CREATE TABLE IF NOT EXISTS deleted_raids (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  content_hash  TEXT,
  character_key TEXT,
  ended_at      TEXT,
  deleted_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_deleted_raids_hash ON deleted_raids (content_hash);
CREATE INDEX IF NOT EXISTS idx_deleted_raids_char_time ON deleted_raids (character_key, ended_at);