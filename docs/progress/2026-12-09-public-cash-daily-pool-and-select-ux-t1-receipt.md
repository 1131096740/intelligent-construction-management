# 2026-12-09 T1 验证回执：公共现金「公司日常」统筹资金用于报销/零星实付 + 账户下拉防泄露与文案对齐

- **变更范围**：
  1. 数据库迁移 `#372`（`services/api/prisma/migrations/20261209120000_public_cash_company_daily_operational_payment/migration.sql`）：更新 `public.jg_registered_operational_payment_conservation()`，允许 `public_cash`（`actualPayerCompanyId IS NULL`）经营性付款（报销/零星采购）扣减 `projectStatus IN ('pending', 'company_daily')` 统筹来源，仍严格阻断跨项目专款及非项目单据挪用项目专款；同步推进 5 份迁移门禁清单至 `372`。
  2. 后端规则：`services/api/src/fund-account/registered-operational-payment.ts` 同步放行 `public_cash` 的 `company_daily` 来源。
  3. 前端逻辑与界面：
     - `apps/web-admin/src/lib/registered-operational-funding.ts` 同步放行 `public_cash` 的 `company_daily` 来源；
     - `ExpenseClaimDetailPage.vue`、`SpotProcurementPaymentDetailPage.vue`、`ExpenseClaimLoanFundsPanel.vue` 修复账户列表加载前或为空时预填原始枚举值导致下拉框露出英文 `public_cash` 的缺陷，并在无可用账户时以醒目警告提示明确原因；
     - `ExpenseClaimDetailPage.vue` 拟付款主体为公共现金时，状态标签、实付页标题/副标题、提示条及二次确认弹窗统一显示「待公共现金付款 / 登记费用报销公共现金实付」。
- **本地单测、类型、UI 与清单核验**：
  - 后端 Jest（4 suites / 157 tests：`registered-operational-payment.spec.ts`、`fund-account.http.spec.ts`、`expense-claim.service.spec.ts`、`funds-workbench.service.spec.ts`）：**157/157 通过**；
  - 后端 `typecheck`、`lint`、`build`：**通过**；
  - 前端 Vitest（3 suites / 12 tests：`registered-operational-funding.test.ts`、`public-cash-workbench-entry.structure.test.ts`、`expense-claim-readonly-cards.test.ts`）：**12/12 通过**；
  - 前端 `vue-tsc --noEmit`、`eslint`、`check:ui`、`vite build`：**全部通过**；
  - `pnpm inspect:release-manifests`（838 routes / 736 wrappers / 424 actions / 0 blockers / POL-21 15/15 / POL-23 ready）与 `pnpm check:business-language`：**全部通过**。
- **真实隔离 PostgreSQL 16 验证**：
  - 命令：`node services/api/prisma/run-public-cash-batch1-local.cjs`（一次性 `postgres:16` 容器，回放至 `#372` `20261209120000_public_cash_company_daily_operational_payment`，受限非超级用户角色 `jg_task01_runtime`）；
  - 结果：`PUBLIC_CASH_BATCH1_ACCEPTED`（含新增 Scenario 5：项目费用报销从 `public_cash` 的 `company_daily` 来源实付 `¥1,200.00`，返回 `201`，余额从 `6000.0000` 扣减至 `4800.0000`，公共现金期末余额 `18469.0000`）；
  - 资源清理：`cleanupVerified: true`（容器 `ae3807feff28...` 与匿名卷 `ea1d593f905b...` 均已强制删除并核验消失）。
- **未覆盖边界**：
  - 合同付款（`registered-payment-funding.ts`）仍维持既有项目收款/垫资专款规则，未在本次放宽 `company_daily`；
  - 本回执覆盖本地单测与真库 PG16 验证，云端 CI 全量门禁与生产同机演练以 PR 流水线及上线回执为准。
