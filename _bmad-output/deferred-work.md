
- source_plan: `_bmad-output/plan-e02-s5-manual-entry.md`
  summary: 手动补录的场次（totals_locked=1）与自动场次合并时的金额口径未验证
  evidence: 若合并时手动那条被当作 keep，明细会并进来但总额被锁死不动，账面可能对不上；需在 E02-S1 合并用例里补一条「keep 为手动场次」的场景才能定性
