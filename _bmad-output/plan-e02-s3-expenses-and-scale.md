---
story: E02-S3
title: 支出明细展开与副本规格
type: feature
created: '2026-12-09'
status: built
baseline_revision: 8b9713b8edcb09ec239d82965b40883445a3d0ca
route: full
route_source: auto
risk: medium
context:
  - _bmad-output/prd-jx3-ledger/tickets/epic-02-raid-ledger.md
  - doc/data-format.md
---

# E02-S3 · 支出明细展开与副本规格

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** CAP-3、KR-1.1

**Problem:** 打开一场账，最想知道的是"这场花了多少、收了多少"。原来的 story 要做详情页、按 BOSS 分组的掉落、品质配色、悬停买家、人数确认——这些都不是用户关心的：掉落只在有支出时才值得看，而且只想看"这笔钱买到了什么"。

**Approach:** 不动页面结构，在列表的支出列上做下钻：点金额就地展开，逐条列出本角色买下的装备与价格。人数彻底退场，换成副本规格（25 人本 / 10 人本 / 其他），只有明确的 5 人本不计入统计。

## Boundaries & Constraints

- 不做详情页；不看品质、买家、别人拍了多少、BOSS 分组
- 不做人数确认与手改、难度补填、`System` 单列
- 单刷识别不做（15 人以上/以下不判），留到真实归档验证后再定
- 规格判不出时记为 unknown 并**计入统计**，宁可多记一场也不漏账

</frozen-after-approval>

## Design Notes

**规格判定放在共享层**（`src/shared/dungeon-scale.ts`），三处复用同一份规则：导入时定 `status`、查询时给行带 `scale`、渲染层取标签文案。

判定顺序：

1. 副本名里的 `N人` 前缀 —— 游戏自己写的规格最可信
2. 内置表（目前只放高置信度的 5 人本名字）
3. 都不中 → `unknown`

表刻意留得很短。错标一个 25 人本会把它从统计里抹掉，比漏一个副本严重得多；没收录的 5 人本落到 `unknown` 只是标签不对，钱不会少。

**「其他」的落库方式**：入库但 `status='excluded'` + `include_in_stats=0` + note「5 人本，不计入统计」。不删数据——用户切到「已排除」筛选还能看见，也能解释为什么这场没进统计。

**支出明细对账**：金额取 `raids.expense_total`（收支账算出的权威值），物品名取 `raid_loot WHERE buyer = 本角色`。两边对不上时补一条「其他支出」差额行，保证"明细合计 = 行上的支出"永远成立，而不是让用户自己去猜缺了什么。

## Implementation Notes

- `src/shared/dungeon-scale.ts`：`parseDungeonScale` / `countsInStats` / `SCALE_LABEL`
- `src/shared/types.ts`：`LedgerRowData.scale`、`RaidExpenseItem`、`RaidExpenses`
- `src/main/services/ledger-query.ts`：行映射补 `scale`；新增 `listRaidExpenses`
- `src/main/services/ledger-store.ts`：`insertRaid` 按规格决定 `status` / `include_in_stats` / note
- `src/main/ipc/ledger.ts` + `src/shared/ipc-channels.ts` + `src/preload/index.ts`：新通道 `ledger:raid-expenses`
- `src/renderer/views/LedgerView.vue`：支出列可点展开、展开行模板、副本列规格标签、无支出行隐藏展开箭头
- `src/renderer/mocks/ledger-mock.ts`：示例数据副本名补规格前缀，新增 `MOCK_EXPENSES` 让展开有东西可看

**列表列宽**：加了 26px 的展开列、副本列 150→170。副本名改成单行省略 + `title`，否则长名字折行会把下面的规格标签顶到第三行，整列行高全歪。

## Verification

- `npm run type-check` 通过（node + web）
- `npm test`：**158 passed / 21 files**（新增 `dungeon-scale` 5 条、`raid-expenses` 5 条）
- UI 截图：`release/screenshots/ledger-expenses.png`（示例数据 9 行，展开第 1 行显示 `2,000 金 · 玄晶·冷龙峰` / `1,200 金 · 破军腰带`）
- 未覆盖：真实归档下的买家名匹配（`raid_loot.buyer` 与 `characters.name` 是否逐字一致），等用户拷一份真机记录再验

## Open

- 副本规格表待真实数据补全（`雷域大泽` 这类无前缀的 25 人本目前落到 `unknown`，会计入统计）
- `doc/requirements.md` FR-03 与 PRD 四处的 10 人门槛已作废，但文档本身未改（见 epic Notes 的 Source conflict）
