# 交付看板：Epic 与 Story 拆分

> 来源：`../prd-jx3-ledger.md`（PRD v1.8.0，2026-12-11；E04 已移除）
> 拆分日期：2026-12-07；状态回写：2026-12-11
> 存储形态：文件式看板（`bmad-agent-po` 依赖的 `_bmad/method/scripts/tickets.py` 在本仓库缺失，未生成 `tickets.toml` 状态机，见文末）

## 拆分原则

- 一个 story = 一个能独立验证、半天到一天做完的切片，不做"半个功能"。
- 每个 story 至少 3 条可当场跑出结果的验收，不写"体验良好"这类不可判的句子。
- epic 之间按**数据依赖**排，不按界面顺序：没有解析就没有账本，没有账本就谈不上统计。
- 一个 story 全部验收通过才能算 done；ac 有一条过不了，就留在原 story 修，不开新 story。

## 顺序与依赖

| 顺序 | Epic | Story 数 | 前置 | 可并行 |
|---|---|---|---|---|
| 1 | E01 目录地基、采集管线与后台驻留 | 8 | — | 无 |
| 2 | E02 场次账本 | 7 | E01-S6、E01-S7 | S6、S7 可与 S2–S4 并行 |
| 3 | E03 多角色总览 | 3 | E02-S1 | 与 E05 并行 |
| 4 | E05 导出、备份与悬浮球 | 3 | E01-S8、E03-S1 | S3 可与 S1/S2 并行 |

## Story 状态（2026-12-11 回写）

> 本仓库没有 `tickets.toml` 状态机，story 的真实状态以各自 plan 文件的 frontmatter `status` 为准；下表是人工回写，每次收尾一条 story 就更新这里。

| Story | 状态 | 凭据 |
|---|---|---|
| E01-S1 ~ S8 | done | `plan-e01-s1` ~ `plan-e01-s8`，均 `status: built` |
| E02-S1 ~ S4 | done | `plan-e02-s1` ~ `plan-e02-s4`，均 `status: built` |
| E02-S5 人工记录账本 | done | `plan-e02-s5-manual-entry.md` |
| E02-S6 角色档案与心法 | done | `plan-e02-s6-school-confirm.md` |
| E02-S7 从聊天记录补全场次收支 | done（**原「进行中面板」已作废并重切**） | v0.3.0 实现，见 `epic-02` 的 E02-S7 与 Notes；本次未走 plan 文件 |
| E03-S1 总览页与统计口径 | done | `plan-e03-s1-overview-and-stats.md`（评审 2 条 medium 已修，无遗留） |
| E03-S2 三类图表 | done | `plan-e03-s2-three-charts.md`（月度折线 + 副本净额/场次切换 + 角色对比；系统收支曲线按决定不做；评审 1 条 low 已修，无遗留） |
| E03-S3 口径一致性与性能 | done | `plan-e03-s3-consistency-and-performance.md`（口径收进 `query-scope.ts`；托盘今日汇总改统一口径；004 索引 + `data_revision` 触发器缓存；5 万场次首屏 P95 1106ms → 176ms；100 组随机对账差异 0） |
| ~~E04-S1 ~ S3~~ | 作废（2026-12-11 整条移除：账本只记本人收支，见 D-PRD-8） | — |
| E05-S1 导出当前筛选 | done | `plan-e05-s1-export-current-filter.md`（CSV / Excel / 图片；评审 1 条 medium 已修，图片需真机复验） |
| ~~E05-S2 备份 / 恢复 / 迁移~~ | 暂缓（2026-12-11 用户决定：先做主线功能） | 见 `_bmad-output/deferred-work.md` |
| E05-S3 悬浮球 | done | 待真机验全屏可见与快捷键降级 |

补充说明：

- **E02-S7 重切原因**：原方案依赖 `current.gkp.jx3dat` 与归档 `.jx3dat`，两者均为加密容器，实测不可解（2026-12-11）。空出的 story 位改承载已落地的「聊天记录补账」，因为它是当前唯一真实入账路径。
- **E03-S1 的收尾口径**：统计页默认「本月」，可切上月 / 全部 / 自定义；合计卡与角色条可下钻到账本并锁定「计入统计」；统计与账本共用同一句 `include_in_stats = 1 AND status != 'excluded'`（评审时把账本侧补齐了）。
- **进行中面板**已移入 PRD「以后再说」，不再占 story 位。

## 里程碑

| 里程碑 | 包含 | 能对外说什么 |
|---|---|---|
| M0 配置可用 | E01-S1 ~ S4 | 用户能在自己机器上完成目录配置，并导出一份诊断报告 |
| M1 真实入库 | E01-S5 ~ S7 | 打一场副本，归档文件能变成一条场次 |
| M2 账本可用 | E01-S8、E02 全部 | 日常记工具有了替代品，可以开始真实使用 |
| M3 看得清 | E03 | 能回答"这个月哪个角色赚最多" |
| M4 可交付 | E05 | 能导出、能备份、能装到别人机器上 |

## 开工闸门

- **E01-S4 是关键闸门**：报告出来之前，解析字段全是猜的。拿到报告后要先回填 `doc/data-format.md` 的六项未知（OQ-7），再动 E02-S1。
- **E02-S1 之前必须定 OQ-9（归并窗口）与 OQ-10（团队 / 角色分类数据来源，含 002 迁移）**，否则归并和列表列都要返工。
- **E05-S3 前先做真机全屏验证**：Win11 优化全屏下悬浮球不可见的话，直接走降级方案，别先写代码。

## 规模汇总

| 规模 | 含义 | Story |
|---|---|---|
| S | 半天内 | E01-S1、E01-S3、E02-S6、E03-S1 |
| M | 一天左右 | E01-S2、E01-S4、E01-S5、E01-S8、E02-S2、E02-S3、E02-S5、E02-S7、E03-S2、E05-S1、E05-S2 |
| L | 一天以上，建议再切 | E01-S6、E01-S7、E02-S1、E02-S4、E03-S3、E05-S3 |

L 的六个建议先做完再判断是否要切成两半，尤其是 E01-S7（幂等 + 补偿）和 E03-S3（口径一致 + 性能），它们各自压着两个不同的失败模式。

## 关于 ticket store

`bmad-agent-po` 的工作流要求 `_bmad/method/scripts/tickets.py` 提供 `status / next / trace` 等命令。本仓库只装了 core-tools，method 模块的脚本目录不存在，所以：

- 没有 `tickets.toml`，没有 `planned / in-progress / done` 的机器状态；
- 推进方式改为：认领一个 story 文件 → 在文件头的 `status` 行改状态 → 验收全过再改 `done`；
- 需要机器看板时，先跑 `bmad setup` 装 method 模块，再把这些文件迁移成正式工单树（届时 story 正文可以直接复用）。

## 文件索引

- `epic-01-directory-and-pipeline.md`
- `epic-02-raid-ledger.md`
- `epic-03-multi-character-overview.md`
- `epic-04-split-and-debt.md`
- `epic-05-export-backup-floating.md`
