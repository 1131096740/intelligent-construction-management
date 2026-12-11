# 2026-12-11 T1 验证回执：全口径结算台账升级、历史接管期初关联缺陷修复与付款台账期初已付展示

- **关联需求与候选基线**：
  - 开发分支：`feat/full-settlement-ledger-and-opening-fixes`（基于 `origin/main` `b42d5b08b`）
  - 候选代码提交：`742e3e607`（含 5 笔连续功能与审查修复提交：`7509dd675`、`1f7f74eaf`、`ff4469f54`、`d54a348ab`、`742e3e607`）
  - 变更分档：**T1（资金与不可逆）**（`验证分档: T1`，`node scripts/verify-verification-tier.mjs --explain` 自动计算 `T1`）
  - 新增数据库迁移：
    - `#390` `services/api/prisma/migrations/20261211140000_simple_upward_historical_signed_settlement_source/migration.sql`（SHA-256：`4611dce013f4781aaa8a99d3adfa8fb9a81528690c36117895686cb52f10fd7f`）
  - 治理基线同步：`database-dynamic-gate-manifest.json`、`dynamic-gate-353.cjs`、`local-staged-tail-qualification.cjs`、`run-database-dynamic-gate-local.cjs` 已同步至 `390` 条迁移；`docs/product/manifests/web-api-wrappers.json` 与 `web-page-actions.json` 已同步（`0 blockers`）。

- **核心交付摘要**：
  1. **「结算台账」（`/结算台账`）升级为全口径已确认结算台账（方案 A）**：
     - 对齐 `/合同台账`（`FullContractLedgerPanel.vue`），将 `/结算台账` 升级为 `FullSettlementLedgerPanel.vue`（基于 `ContractRelationshipLedgerService(section="settlements")`），严格分 4 张独立关系小计卡片展示（表内下游成本、表外下游成本、对上应收、业主收入），绝不跨关系混加，导出 Excel 亦不跨关系求和。
     - 统一纳入历史接管期初结算、已签结算、表外/对上补录结算、业主结算及旧系统结算；历史期初编号格式化为可读的 `<合同编号> · 历史期初`（不再暴露原始 `HT-OPEN-<uuid>`），原单跳转直达 `/历史合同接管?projectId=...&takeoverId=...` 或 `/结算工作台/已签登记?projectId=...&settlementId=...`；并过滤已作废合同（`voidedAt <= cutoff`）。
     - 统一 `/结算台账` 菜单权限与数据可见权限（覆盖 `CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS ∪ CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS`，修正 `super_admin`、`comprehensive_staff` 等静默空表问题），并修正 `JgFilterBar.vue` 390px 移动端按钮被输入框遮挡以及未提交关键词误入导出的问题。
     - 同步理顺合同岗 `/结算工作台`（`SettlementListPage.vue`）：修正「历史结算记录」标题、移除自指无效的「返回结算工作台」按钮，并将「已签结算登记」主按钮常驻页头。
  2. **修复真 Bug 1（`#682` 方案 A 对上简易历史合同在「已签结算登记」被误判为表内下游）**：
     - 迁移 `#390` 更新 `public.jg_historical_signed_settlement_source_v1`，新增 `#682` 方案 A 对上简易历史合同分支（关联确认接管根版本 `tv` 与当前有效版本 `v`，即使后续发生 v2 补充协议替代依然稳健归类为 `upward`），并保持 `REVOKE ALL FROM PUBLIC`。
     - 应用层 `SignedContractSettlementService` 同步增加纵深防御（`contracts` / `overview` / `paymentBasis` / `save` 拦截历史对上合同以 `downstream` 身份进入），即便在迁移前代码先行也不发生下游成本误计。
  3. **修复真 Bug 2（往来对账单期初结算双算 + 经办人误报 403）**：
     - `CounterpartyStatementService` 查询 `Settlement` 时在 SQL 与内存双层排除 `sourceType = "historical_takeover"` / `sourceTakeoverId != null`（期初结算已由 `takeover.historicalSettledCents` 单独计入），防止期初结算被叠加两次并避免 `preparedByUserId = null` 导致 `contract_staff` 触发 403；同时对 `takeoverLevel === "NONE"` 跳过额外累加 `historicalAdvancePaidCents`，防止旧版无等级接管预付款双算。
  4. **修复真 Bug 3（合同详情「资金与结算」页明细空 & 保守可申请余额错算为 ¥0.00）**：
     - `ContractReadService` 与 `ContractDetailFundsTab.vue` 纳入历史接管期初结算、期初已付与已复核 `SignedContractSettlement` 明细并支持按 `detailPath` 跳回原单；修正 `conservativeAvailableCents` 漏加历史期初已结算与已签结算的问题，并按 `historicalAdvancePaymentBasis` 同步扣减未抵扣历史预付及未退还质保金，对齐付款校验口径；同时扩展已签结算读取岗位范围并屏蔽付款明细中的原始 `HT-OPEN-*`。
  5. **「付款台账」（`/付款管理`）用同样直觉展示历史接管期初已付**：
     - `PaymentReadService` 与 `PaymentListPage.vue` 在只读层为未逐笔录入 `ContractTakeoverHistoricalPayment` 的已确认非对上、未作废历史接管合同合成期初已付展示行，打标「历史接管期初」、点击「查看原单」直达 `/历史合同接管`，明确提示仅作台账展示与应付核销、不重复扣减当前可用资金。

- **本地验证结果（候选提交 `742e3e607`）**：
  - **门禁与静态检查**：
    - `pnpm verify:verification-tier:local`：**T1**；
    - `pnpm check:migration-baseline`：**PASS**（`390` 条迁移、终态 `#390` 校验和一致、`drift: []`）；
    - `pnpm typecheck` / `pnpm --filter @jiangkong/web-admin typecheck:e2e` / `pnpm lint` / `pnpm --filter @jiangkong/web-admin check:ui` / `pnpm --filter @jiangkong/web-admin build`：**全部 PASS**；
    - `pnpm test:ci-orchestration`（`276/276`）、`pnpm check:architecture-boundaries`（`1655` 文件 `0` 违规）、`pnpm check:business-language`、`pnpm inspect:release-manifests`（`893 routes / 476 actions / 15/15 POL-21 / POL-23 ready / 0 blockers`）：**全部 PASS**。
  - **后端 Jest 与共享包 Vitest**：
    - 受影响与相邻后端测试套件 **73/73 套件通过（2 跳过），963/963 用例 PASS**（含独立复核核心 8 套 / 234 条用例 3.3s 全绿）；
    - `packages/shared-domain` 全量 Vitest：**PASS**；
    - `apps/web-admin` 全量 Vitest：**298/298 文件、2,235/2,235 用例 PASS**。
  - **真实隔离 PostgreSQL 16 验证（一次性容器，已销毁 0 残留）**：
    - 在真实 `postgres:16` 容器对迁移 `#390` 做双重幂等应用及受限角色 `jg_m390_runtime` 权限与业务断言（`REVOKE ALL FROM PUBLIC` 拒绝、`#682` v1 与 v2 替代后均识别为 `upward`、异常对上返回 `NULL`、普通下游排除）：**全部 PASS**；
    - `pnpm verify:issue421-ledger:local`（真实 PG16 + Nest HTTP）：**6/6 PASS**（`ISSUE421_RECEIPT status=PASSED`）。
  - **真实 Chromium 浏览器 E2E**：
    - `CI=true pnpm --filter @jiangkong/web-admin exec playwright test --config playwright.config.ts e2e/signed-settlement-ledger-precision.e2e.ts`（桌面 `1440×900` / 平板 `820×1024` / 手机 `390×844`）：**3/3 PASS**（含 20 位金额 `toBeInViewport({ ratio: 1 })` 校验及未提交关键词不污染导出验证）。

- **未覆盖边界与发布注意事项**：
  1. 从迁移 `#1` 到 `#390` 的完整顺序分段重放（`run-database-dynamic-gate-local.cjs`）及全站浏览器回归矩阵留待 GitHub PR CI 自动执行验证；
  2. `/付款管理`、`/结算工作台` 与合同详情「资金与结算」Tab 由后端单测、前端结构测试与生产构建覆盖，未单独编写新 Chromium E2E；
  3. 本次变更包含新增数据库迁移 `#390`，后续部署至腾讯云生产服务器（`jgzg-prod`）须归入含迁移的受控发版窗口（先备份与迁移演练），不可按零迁移热更新发布。
