
- source_plan: `_bmad-output/plan-e02-s5-manual-entry.md`
  summary: 手动补录的场次（totals_locked=1）与自动场次合并时的金额口径未验证
  evidence: 若合并时手动那条被当作 keep，明细会并进来但总额被锁死不动，账面可能对不上；需在 E02-S1 合并用例里补一条「keep 为手动场次」的场景才能定性
- source_plan: none
  summary: E03-S3 口径一致性与性能（排队，未开工）
  evidence: 用户 2026-12-11 给出的推进队列里排在 E03-S2 之后，本次 build 只做 E03-S2

- source_plan: none
  summary: E04-S1 插件口径复算（排队，未开工）
  evidence: 队列中的下一条 epic，与 E03-S2 无可复用代码，必须单独立项

- source_plan: none
  summary: E04-S2 分账方案与每人应收（排队，未开工）
  evidence: 依赖 E04-S1 的复算结果，未开工部分不能与 S1 合并成一个目标

- source_plan: none
  summary: E04-S3 实发登记（排队，未开工）
  evidence: 依赖 E04-S2 的应收列表，属独立可交付

- source_plan: none
  summary: E05-S1 导出当前筛选（排队，未开工）
  evidence: 依赖 E03-S1 的筛选与汇总，但与图表是不同交付物

- source_plan: none
  summary: E05-S2 备份、恢复与数据目录迁移（排队，未开工）
  evidence: 与导出无共享代码，独立可发布

- source_plan: none
  summary: E05-S3 悬浮球（排队，未开工）
  evidence: 依赖 E01-S8 且有真机全屏验证闸门，不能与前几条同批做

