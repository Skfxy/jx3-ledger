-- 003_raid_totals_lock.sql
-- 人工改过的金额不再被自动重算覆盖
--
-- `raids.income_total / expense_total / net_total` 一直是「明细算出来的」，
-- 于是 `recomputeTotals()` 随时可以重写它们。行内改账上线后，用户手动定的数
-- 必须高于明细：一个人把工资从 2000 改成 2100，插不出一条 +100 的收支明细来解释
-- （明细里的金额只能是非负数，减不回去），只能直接改总额。
--
-- 所以加一个锁位：改过金额就置 1，`recomputeTotals()` 见到 1 就跳过。
-- 拆分是结构性操作，会把锁清掉后重算——明细都换了，旧的总额没有意义。
--
-- 修改规则：只增不删，默认 0 等于「没改过」，对历史数据没有影响。

ALTER TABLE raids ADD COLUMN totals_locked INTEGER NOT NULL DEFAULT 0;
