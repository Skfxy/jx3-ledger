-- 002_import_signature.sql
-- 导入留痕：把「文件身份」与「这次尝试」拆成两个字段
--
-- 001 在 import_logs.import_key 上建的是 UNIQUE 索引，而 epic 要求
-- 「同一归档连扫 3 次 → raids 只有 1 条、import_logs 记 2 条 duplicate」。
-- 同一个键插第二次就会撞唯一约束，所以：
--   signature   稳定身份 = sha1(源文件路径 + '|' + content_hash)，用来判断「处理过没有」
--   import_key  每次尝试唯一 = sha1(signature + '|' + 尝试时间)，让历史能完整留下
--
-- 修改规则：只增不删；这里只动索引与一个新增列，不碰任何已有数据。

ALTER TABLE import_logs ADD COLUMN signature TEXT;

DROP INDEX IF EXISTS idx_import_key;

CREATE INDEX IF NOT EXISTS idx_import_key ON import_logs (import_key);
CREATE INDEX IF NOT EXISTS idx_import_signature ON import_logs (signature);
