
- source_plan: `_bmad-output/plan-e02-s5-manual-entry.md`
  summary: 手动补录的场次（totals_locked=1）与自动场次合并时的金额口径未验证
  evidence: 若合并时手动那条被当作 keep，明细会并进来但总额被锁死不动，账面可能对不上；需在 E02-S1 合并用例里补一条「keep 为手动场次」的场景才能定性
- source_plan: none
  summary: E03-S3 口径一致性与性能（排队，未开工）
  evidence: 用户 2026-12-11 给出的推进队列里排在 E03-S2 之后，本次 build 只做 E03-S2

- source_plan: none
  summary: ~~E04-S1 插件口径复算~~（2026-12-11 作废：整条 E04 移除，见 PRD D-PRD-8）
  evidence: 归档不可解、聊天补账不含他人明细，复算既无数据源也无对象

- source_plan: none
  summary: ~~E04-S2 分账方案与每人应收~~（2026-12-11 作废：同上）
  evidence: 用户判定「账本只做本人收账，其他玩家收支全部忽略」，分账不在范围内

- source_plan: none
  summary: ~~E04-S3 实发登记~~（2026-12-11 作废：同上）
  evidence: 实发登记的对象是其他玩家，同在移除范围

- source_plan: none
  summary: E05-S1 导出当前筛选（排队，未开工）
  evidence: 依赖 E03-S1 的筛选与汇总，但与图表是不同交付物

- source_plan: none
  summary: E05-S2 备份、恢复与数据目录迁移（排队，未开工）
  evidence: 与导出无共享代码，独立可发布

- source_plan: none
  summary: E05-S3 悬浮球（排队，未开工）
  evidence: 依赖 E01-S8 且有真机全屏验证闸门，不能与前几条同批做

- source_plan: none
  summary: E05-S2 备份、恢复与数据目录迁移（用户 2026-12-11 决定暂缓）
  evidence: 用户原话「备份工作暂时不做，先完成主线功能」；本仓库是单机单库、账本可随时重建，备份的边际价值低于悬浮球与口径一致性

- source_plan: none
  summary: 账本页「记一笔」以外的入口全部撤下（2026-12-11 用户要求「按钮仅保留记一笔」）
  evidence: 合并 / 最近改账 / 导出三个按钮与拆分、查看两列一并从 LedgerView 删除，多选列随之取消；主进程的 merge / split / export IPC 与 export-format.ts 全部保留，恢复时只需在 .toolbar 加回按钮并在表格补回操作列。E05-S1 的 UI 部分因此回到未交付状态

