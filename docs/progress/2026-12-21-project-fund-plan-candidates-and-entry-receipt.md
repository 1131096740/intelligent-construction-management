# 项目资金计划：正式台账全口径对齐与多入口前置（T1 回执）

- 日期：2026-12-21
- 分支：`fix/project-fund-plan-candidates-and-entry`
- 验证分档：`T1`（涉及数据库迁移 `#413`、资金计划候选聚合/提交校验与余款撤回守卫）
- 关联规格：[docs/specs/2026-12-18-project-fund-plan.md](file:///Users/leoyang/Projects/建工智管/docs/specs/2026-12-18-project-fund-plan.md)

## 问题首因（生产只读核验）

1. 生产环境 `草海二标` 及全站 40/41 份生效施工企业（表外）合同存放在正式 `Contract` 表（`ContractVersion.signingSubjectType = 'affiliate'`），而非 `ProjectAffiliateContractFact`；原候选聚合服务跳过正式 `Contract` 表的表外合同，导致弹窗返回 0 份。
2. 原候选聚合过滤掉了历史接管确认生成的期初结算（`Settlement.sourceType = 'historical_takeover'` / `HT-OPEN-*`），且查询 `SignedContractSettlement` 误用了 `contractKind = 'inside'`（真实枚举为 `'downstream'`），不限额合同误判 `'uncapped'`（真实值为 `'unlimited'`）。
3. 前端 `payment-plan.helpers.ts` 在提交映射中将表外行的 `contractId`/`contractVersionId` 置空，表内按 `settlement` 付款时未保留 `settlementId`，选合同弹窗以 `affiliateContractLedgerId` 为唯一键并在我方合同为 0 时仍停留在表内页签。
4. 侧边栏 2.0 将「项目资金计划」放在「资金与财务」分组后段且对项目/合同/综合/物资角色默认折叠，业务高频页面缺少直达入口。

## 关键改动

1. **贯彻业务铁律**：确认进入正式台账的历史接管合同与期初结算，与新签合同一视同仁，不再区分为两套口径。
2. **数据库迁移 `#413`**（`20261221010000_project_fund_plan_system_affiliate_contracts`）：
   - 扩展 `PaymentPlanItem_subject_source_chk` 支持正式 `Contract(affiliate)`（`signed_settlement` / `settlement` / `contract_due`，继续严禁表外 `contract_advance` 与指定我方拟出款账户）；
   - 扩展 `PaymentRequest_remaining_withdrawn_cents_check` 与 `jg_guard_payment_remaining_withdrawal_v1()` 覆盖 `settlement`；
   - 同步全部 6 处迁移基线文件至 `413`。
3. **后端与共享领域**：
   - `PaymentPlanCandidateService` 统一加载 `Contract(our_company + affiliate)`、修正 `SignedContractSettlement(contractKind='downstream')`、纳入生效 `Settlement`（含 `HT-OPEN-*` 并防与 `ContractTakeover` 重复扣减）、支持 `amountLimitType = 'unlimited'`；
   - `PaymentPlanService` 完整支持正式 `Contract(affiliate)` 的建单、确定性加锁、原子提交生成子 `PaymentRequest`（保留 `contractId`/`contractVersionId`/`settlementId`）；
   - `PaymentPlanBalanceService` 补充从正式 `ContractVersion(affiliate)` 回退读取施工企业名称。
4. **前端修复与三大直达入口**：
   - 修复 `payment-plan.helpers.ts`、`PaymentPlanCandidateDialog.vue`、`PaymentPlanFormPage.vue`、`PaymentPlanDetailPage.vue` 的键名、来源映射、不限额合同「不限总额」展示与自动切换表外页签；
   - 在「付款工作台」「付款台账」「项目经营」页头新增直达按钮，并将侧边栏「项目资金计划」前移至「资金与财务」前排。

## 本地验证结果

- `packages/shared-domain`：`test`（47 文件 / 386 用例）、`typecheck`、`lint`、`build` 全绿。
- `services/api`：`jest`（`payment-plan/` + `project-fund-plan-migration.spec.ts` + `payment-remainder-withdrawal-phase0.spec.ts`，5 套件 / 47 用例）、`typecheck`、`lint`、`build` 全绿。
- `apps/web-admin`：`vitest`（`payment-plans/` + `routes/index.test.ts` + `payments/`，19 文件 / 267 用例）、`typecheck`、`lint`、`check:ui`（339 文件 0 违规）、`build` 全绿。
- 仓库门禁：`check:migration-baseline`（`413` clean）、`test:ci-orchestration`（293/293）、`check:business-language`、`check:architecture-boundaries`（1894 文件 0 新增违规）、11 步 `inspect-release-manifests.mjs --check` 全绿。
- 真实隔离 PostgreSQL 16 实测：全量 Prisma schema + 迁移 `#411` + 迁移 `#413` 原文执行通过，5/5 约束与触发器探针全部通过（允许正式 `Contract(affiliate)` 走 `settlement` / `contract_due` 及子单余款撤回；数据库层拒绝 `affiliate + contract_advance` 与 `affiliate + plannedPayerAccountScopeKey`），一次性容器与匿名卷按规范清零（0 泄漏）。
