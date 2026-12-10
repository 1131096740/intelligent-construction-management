# 2026-12-11 T1 验证回执：费用报销 / 零星费用 / 零星材料 / 员工暂支「已含期初核对余额内」历史核销通道（Issue #704）

- **关联需求与候选基线**：
  - GitHub Issue：`#704`（`feat(funds,payments): 费用报销(BX)/零星费用(LXFY)/零星材料(LXFK)/员工暂支(JK)已批待付单据补齐「已含期初核对余额内」历史核销通道`）
  - 开发分支：`feat/704-operational-payment-opening-treatment`（基线 `origin/main` `486f11395`）
  - 候选代码提交：`8a55a4648443b4bd808eaf207e86a0c0971b4afa`（`feat(funds,payments): 补齐费用/零星材料/暂支已含期初余额历史核销通道 (#704)`，41 files changed）
  - 变更分档：**T1（资金与不可逆）**（`pnpm verify:verification-tier:local --declare T1` 自动计算 `T1 ✓`）
  - 新增数据库迁移：`#387` `services/api/prisma/migrations/20261211010000_operational_payment_and_loan_opening_treatment/migration.sql`（SHA-256：`eb725088c1b6bfc388ced76622dd997b547b9ef452d565bd405664d6171e29d2`，动态门禁 5 处基线清单已同步至 `#387`）

- **核心方案与四本账红线核验**：
  1. **数据库层（Migration `#387` + Prisma Schema）**：
     - `RegisteredOperationalPayment`：`registrationId` 允许为 `NULL`，新增 `openingTreatment`（默认 `'not_included'`）、`openingReason`、`openingEvidence` 及 `CHECK` / 索引；`jg_registered_operational_payment_allocation()` 拒绝 `included_in_opening` 关联资金来源扣减；`jg_registered_operational_payment_conservation()` 严格区分 `included_in_opening`（`registrationId IS NULL`、`openingReason` 非空、`paidAt <= prior.asOfDate`、0 分摊、允许 `balanceYuan IS NULL`）与 `not_included`（放行同日 `paidAt === asOfDate`）。
     - `EmployeeProjectLoanEntry`：新增 `openingTreatment`、`previousFundRegistrationId`（外键指向 `FundAccountBalanceRegistration`）、`openingReason`、`openingEvidence`，更新约束并新增 `BEFORE INSERT` 触发器 `jg_employee_loan_opening_treatment_guard()`，在库层硬阻断超核对日、空说明或错误挂接余额版本的放款记录。
     - 公共现金与经营账触发器：`jg_validate_expense_public_cash_fact_v1()`、`jg_validate_expense_public_cash_impact_v1()`、`jg_validate_spot_public_cash_fact_v1()` 校验 `openingTreatment`，在保持既有 `not_included` 快照零漂移的同时，库层阻断 `included_in_opening` 写入 `public_cash_funds_decrease`。
     - 所有新增/更新触发器函数均显式回收 `PUBLIC` 默认执行权限。
  2. **后端业务、四本账与账户历史明细**：
     - `RegisteredOperationalPayment`（`BX` / `LXFY` / `LXFK`）与 `EmployeeLoanFunding`（`JK`）均接入三态日期防呆（早于核对日锁死历史核销、同日允许按余额与可用来源二选一、晚于核对日锁死正常实付）及未知余额账户仅允许历史核销保护；DTO 层（`RecordExpenseClaimPaymentDto`、`RecordSpotProcurementPaymentDto`、`RecordLoanDisbursementDto`）同步校验 `sourceAllocations` 与 `openingReason`。
     - **原业务单据**：正常推进至 `paid` / `disbursed`；`BX` 自动生成终付归档 PDF；`JK` 正常计入员工项目借款台账余额并参与后续报销冲抵。
     - **资金账户台账**：`included_in_opening` 不扣减余额、不扣减来源批次、不新增余额登记版本（`registrationId = null`），并兼容事后原执行退款（`ExpenseClaimPaymentRefundService`）。
     - **项目经营账**：`BX` / `LXFY` 仅记 `payable_decrease`、跳过 `*_funds_decrease`；`JK` 仅记 `receivable_increase`、跳过 `company_project_funds_decrease`；`LXFK` 跳过写入仅含资金扣减的执行事实（项目成本只计一次，绝不重复）。
     - **资金账户历史明细**：`fund-account-history-details.ts` 查出 `included_in_opening` 的运营付款与员工暂支记录，标记 `affectsBalance: false`、`includedInOpening: true`、`direction: "none"`、`changeYuan: null`，附带 `originalAmountYuan` 与可跳转 `detailPath`（默认勾选折叠隐藏，手动勾选后展示）。
  3. **前端交互与 UI 规范（`#662`）**：
     - 抽象纯逻辑助手 `apps/web-admin/src/lib/operational-payment-opening.ts` 与公共 TDesign 表单组件 `apps/web-admin/src/components/OperationalPaymentOpeningFieldset.vue`，统一接入费用报销/零星费用详情（工作台与动作页双入口）、员工暂支放款面板、零星材料付款详情共 4 处付款/放款表单；全量通过 `check:ui` 与清单校验。

- **本地全量 T1 验证矩阵（全部通过）**：
  - **API 定向 Jest（9 suites）**：全部 **PASS**
    - `record-expense-claim-payment.dto.spec.ts`、`employee-loan-funding.spec.ts`、`expense-claim-operating-source.adapter.spec.ts`、`spot-procurement-operating-source.adapter.spec.ts`、`fund-account-history-details.spec.ts`、`issue704-operational-payment-opening-migration-387.spec.ts`、`operating-projection-watermark-migration-386.spec.ts`、`expense-claim.service.spec.ts`（82 tests）、`expense-claim-payment-refund.spec.ts`。
  - **API 静态门禁**：`pnpm --filter @jiangkong/api typecheck` **PASS（0 errors）**；`pnpm --filter @jiangkong/api lint` **PASS（0 errors, 0 warnings）**。
  - **Web Admin 单测与治理门禁**：
    - Vitest：`operational-payment-opening.test.ts`（4/4）、`fund-account-ledger.helpers.test.ts`（6/6）、`src/pages/expense-claims/`（14 files / 51 tests）、`src/pages/spot-procurement/`（12 files / 180 tests）全部 **PASS**；
    - `pnpm --filter @jiangkong/web-admin typecheck` **PASS**、`lint` **PASS**、`check:ui` **PASS**。
  - **全站发布清单与 CI 脚本门禁**：
    - `pnpm inspect:release-manifests --check`：**10/10 PASS**（890 routes、802 wrappers、473 actions、0 blockers、POL-21 15/15、POL-23 ready）；
    - CI 仓库脚本套件（9 个 `.test.mjs/.test.cjs`）：**266/266 PASS**（含迁移基线与动态门禁 `#387` 校验）；
    - `pnpm verify:verification-tier:local --declare T1`：**自动计算 `T1`，声明 `T1 ✓`**。
  - **真实隔离 PostgreSQL 16（非超级用户 `jg_task01_runtime`）全链路验收**：
    - 命令：`node services/api/prisma/run-issue704-operational-payment-opening-local.cjs`
    - 回执摘要：`ISSUE704_PG16_RECEIPT`
      - `status`: **`PASSED`**
      - `candidateSha`: `8a55a4648443b4bd808eaf207e86a0c0971b4afa`
      - `terminalMigration`: `20261211010000_operational_payment_and_loan_opening_treatment`（`tailAppliedCount: 60`）
      - `runtimeRole`: `jg_task01_runtime`（`runtimeSuperuser: false`）
      - `cleanupVerified`: **`true`**（一次性容器 `d785578be194...` 与匿名卷 `f53159c40413...` 已强制销毁并核验 0 残留，`durationMs: 22785`）
    - 实测覆盖全部 7 组全链路场景：
      1. `LXFY` 公共现金 `included_in_opening` + 3 项防呆拦截（非空分摊 400 / 早于核对日扣余额 409 / 晚于核对日历史核销 409）+ 库层分摊触发器拦截 + 公共现金见证表 0 残留 + 经营账仅记 `payable_decrease`；
      2. `BX` 甲/乙两家公司 `included_in_opening` + 自动生成 2 份终付归档 PDF + 经营账仅记 `payable_decrease`；
      3. `LXFK` 公共现金 `included_in_opening` + `registrationId = null` + 经营账跳过执行扣减事实（成本仅计一次）；
      4. `JK` 甲公司及丙公司（未知余额 `balanceYuan = null`）`included_in_opening` + 员工借款余额精确累计 2,500.00 元 + 库层 `jg_employee_loan_opening_treatment_guard` 触发器拦截超核对日入库 + 4 个资金账户余额与版本严格 0 变动；
      5. 同日 `paidAt === asOfDate` 允许选择 `not_included` 正常扣减公司账户余额（30,000.00 → 29,900.00）；
      6. `GET /fund-accounts` 历史明细完整带出 4 类 `includedInOpening: true` 记录（`affectsBalance: false`、`direction: "none"`、`changeYuan: null`、`detailPath` 可点开）；
      7. `LXFY` 历史核销单据事后部分退款成功 + 全部 11 条经营事实与 6 个来源适配器重算深度比对 0 差异 + `replaySource` 幂等回放 0 漂移。

- **未覆盖边界与待所有者确认事项**：
  1. **待推送与发版授权**：本次改动仅提交于本地功能分支 `feat/704-operational-payment-opening-treatment`，尚未推送远端、未提 PR、未合入 `main`，也未对腾讯云生产环境（`jgzg-prod`）、生产数据库或 COS 做任何写入。
  2. **生产迁移 `#387` 上线后核销操作**：待 PR 合并并按生产发布规程执行迁移 `#387` 上线后，综合部主管与出纳即可在页面上对 2026-12-07 之前已付讫的 `BX / LXFY / LXFK / JK` 已批待付单据直接选择「已含在当前核对余额内」完成历史核销。
  3. **浏览器手工点验**：本次前端已通过 Vitest 单元/结构测试、TypeScript、ESLint、`check:ui` 及全站动作清单门禁，尚未额外运行完整 Playwright 全站矩阵；如合并前需要，可在 GitHub CI 或本地按需加跑。
