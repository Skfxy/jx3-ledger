-- 004_query_indexes.sql
-- E03-S3：给 5 万场次的统计查询补索引，并给聚合结果一个可靠的失效信号。
--
-- 1) 时间区间比较写的是 datetime(r.started_at)，对列做函数调用，
--    001 里的 idx_raids_char_time 走不了范围扫描，所以另建一条表达式索引；
--    查询里必须保持同样的 datetime(started_at) 写法才会命中。
-- 2) 口径过滤是 include_in_stats = 1 AND status != 'excluded'，
--    统计页还要按 dungeon_name 分组，前缀放这两列能把整表扫描收窄。
-- 3) 统计页在 5 万场次下首屏超过 300ms（实测 P95 ≈1.1s），所以聚合结果要缓存；
--    缓存不能靠调用方记得清，改成由触发器自己涨版本号：
--    任何对 raids / characters 的写都会 bump，读侧只比一个整数，
--    以后新增写入口（导入、补账、改账、合并、拆分）不用再补一行「记得清缓存」。

-- 3) 首屏列表按 datetime(started_at) 倒序取前 50 行。没有合适的索引时，
--    SQLite 要把 5 万行全部算一遍 datetime 再排进临时 B 树（实测 144ms）。
--    把排序列放在索引最左、口径两列跟在后面：索引本身就是排好序的，
--    顺着扫、一边扫一边按口径过滤，凑够一页就停，不用建临时表。
CREATE INDEX IF NOT EXISTS idx_raids_started_dt
  ON raids (datetime(started_at), include_in_stats, status);

CREATE INDEX IF NOT EXISTS idx_raids_scope
  ON raids (include_in_stats, status, dungeon_name);

CREATE TABLE IF NOT EXISTS data_revision (
  id     INTEGER PRIMARY KEY CHECK (id = 1),
  value  INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO data_revision (id, value) VALUES (1, 0);

CREATE TRIGGER IF NOT EXISTS trg_raids_rev_insert
AFTER INSERT ON raids
BEGIN
  UPDATE data_revision SET value = value + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_raids_rev_update
AFTER UPDATE ON raids
BEGIN
  UPDATE data_revision SET value = value + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_raids_rev_delete
AFTER DELETE ON raids
BEGIN
  UPDATE data_revision SET value = value + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_characters_rev_update
AFTER UPDATE ON characters
BEGIN
  UPDATE data_revision SET value = value + 1 WHERE id = 1;
END;
