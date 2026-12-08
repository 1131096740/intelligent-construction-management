# 2026-12-08 第一批：现金账户纳入付款主体与项目成本归属（T1 验证回执）

- **分支**：`feat/public-cash-payment-and-project-cost`（隔离工作树 `/Users/leoyang/Projects/建工智管-wt-public-cash-batch1`）
- **比较基点**：`8228ee9b77bfbac261f4ea8b5fd2c49c7766a02f`（`origin/main`）
- **代码候选 SHA**：`4edf64c3aa63ef3d45ad3ce76d493f3ea9031a2d`
- **变更分档**：`T1`（由 `node scripts/verify-verification-tier.mjs --explain --declare T1` 自动计算并确认 `声明：T1 ✓`，62 个改动文件）
- **新增数据库迁移**：第 366 号 `services/api/prisma/migrations/20261208180000_public_cash_payment_subject_and_project_cost/migration.sql`
  - 终点迁移 SHA-256：`07fce101c5fe8c465c43488b11e2d95f22fcd5131dee3b04df4beaeb985fdde2`
  - 366 迁移台账摘要（`CANDIDATE366`）：`17e98e565199d6b251153e227102c5d3d0ab418ded835c257d0b337c688542d3`
- **需求规格文档**：`docs/specs/2026-12-08-public-cash-payment-subject-project-cost-and-cash-return.md`

## 改动摘要

1. **数据库迁移与触发器守恒（第 366 号迁移）**
   - 放开 `ExpenseClaim.companyEntityId`、`GeneralProcurement.companyEntityId`、`RegisteredOperationalPayment.projectId` 与 `RegisteredOperationalPayment.originalDebtorCompanyId` 可空约束；新增 `ExpenseClaim.paymentSubjectKind`（`company | public_cash | pending`）、`paymentSubjectNameSnapshot` 及已审未付单据调整审计列（`paymentSubjectAdjustedAt/ByUserId/Reason`）；新增 `SpotProcurementPayment.payerAccountKind`。
   - 放开项目关联报销/综合采购的 `ExpenseClaim_cost_bearing_company_check`、`jg_expense_cost_bearing_company_frozen()`（仅允许未付的 `approved_pending_payment` 项目单据经留痕接口释放为项目承担，保留事后不可逆冻结）与 `guard_general_procurement_payment()`。
   - 扩展 `RegisteredOperationalPayment_public_cash_payer`、`jg_registered_operational_payment_conservation()`、`jg_validate_expense_public_cash_fact_v1()`、新增 `jg_validate_spot_public_cash_fact_v1()` / `jg_validate_spot_public_cash_impact_v1()`，以及同时兼容标准库与生产 Task16 已安装库（`jg_registered_payment_fact_guard` / `jg_registered_payment_cash_impact_guard`）的 `OperatingFact` / `OperatingImpactEntry` 校验。
2. **后端领域权限、业务接口与经营账投影**
   - `packages/shared-domain/src/permissions.ts`：`spot_procurement.payment.execute` 向 `comprehensive_director` 开放，用于零星材料付款由在任公共现金保管人执行现金出款（同时在服务端按实付账户硬隔离：综合部主管只能动公共现金、财务人员只能动我方公司账户）。
   - 费用报销 / 零星费用、综合采购、零星材料付款统一开放「三家我方公司 + 公共现金 + 待付款时确定」作为拟付款主体；选择具体项目时默认「成本归属：归属本项目」，仅「公司日常」要求指定公司或公共现金（且禁止「待付款时确定」）。
   - 新增已审未付单据调整接口 `POST /expense-claims/:claimId/payment-subject`，支持像生产单 `BX-20261208-004` 这类已审未付单在不作废重审的情况下改回「公共现金 + 成本归属本项目」，并由 `OperatingProjectionService` 立即将原公司主体分账成本清零、项目合并经营账保持完整。
   - `OperatingLedgerService` 新增 `hasRegisteredSpotCash()`，确保零星材料公共现金实付写入经营事实时严格校验同事务正式实付记录与无公司公共现金容器。
3. **前端 Web Admin 交互与发布清单**
   - 费用报销/零星费用提单与详情、综合采购提单与详情、零星材料付款维护与实付面板全部采用 TDesign Vue Next + `--jg-*` 语义变量改造；支持已审未付单的「调整付款主体与成本归属」弹窗、跨口袋实付提示与保管人专属现金实付按钮。
   - 同步刷新全站发布清单与能力矩阵（`docs/product/manifests/` 与 `docs/product/whole-site-capability-matrix.md`），零阻塞项。

## 真实 PostgreSQL 16 验收期间拦截并修复的 6 个真库缺陷

1. `jg_validate_expense_public_cash_fact_v1()` 原用 `=` 比对可空 `originalDebtorCompanyId`，改用 `IS NOT DISTINCT FROM`。
2. `jg_expense_cost_bearing_company_frozen()` 拦截了已审未付单据向「归属本项目」的受控调整，已放开带留痕的未付释放并保留已付冻结。
3. `ExpenseClaim_cost_bearing_company_check` 原限制关联采购单不可指定项目成本承担，已调整。
4. `guard_general_procurement_payment()` 原在综合采购付款单选择公共现金/待确定时报错，已按项目承担与非空公司匹配规则放行。
5. `RegisteredOperationalPayment_public_cash_payer` 检查约束原仅允许 `expenseExecutionId`，已扩展覆盖 `spotExecutionId`。
6. `OperatingLedgerService.validateFact()` 原仅核验 `expense_claim_payment_execution` 公共现金来源，已补齐 `spot_procurement_payment_execution` 的 `hasRegisteredSpotCash()` 核验。

## 验证命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 真实隔离 PostgreSQL 16 HTTP E2E（干净 SHA `4edf64c3a`，受限非超管角色 `jg_task01_runtime`） | `node services/api/prisma/run-public-cash-batch1-local.cjs` | **PASSED**（`worktreeClean: true`，`runtimeSuperuser: false`，4 大场景全绿；场景 2 模拟 `BX-20261208-004` ¥5,481.00 调整前雄程商贸分账 `548100` 分 → 调整后 `0` 分、项目合并账保持 `598100` 分；公共现金池最终余额守恒 `13669.0000` 元 = 项目池 `8819.0000` + 非项目备用池 `4850.0000`；场景 4 零星材料公共现金实付生成 `OperatingFact` `9cfc36db-7e38-47e5-a04b-d0f567fb58ab`；容器 `95fa849035ae` 与匿名卷 `d11c098827e3` 已核验删除，耗时 `40.2s`） |
| 变更分档校验 | `node scripts/verify-verification-tier.mjs --explain --declare T1` | **通过**（`声明：T1 ✓`，62 个改动文件） |
| 数据库迁移基线校验 | `pnpm check:migration-baseline` | **通过**（`status: "clean"`, `drift: []`, 366 迁移，校验和 `07fce101...fdde2`） |
| CI 编排与基线自测 | `pnpm test:ci-orchestration` | **通过**（全量通过） |
| 本地 Docker 匿名卷清理回归 | `pnpm verify:docker-cleanup:local` | **通过**（`checked: 55`，含新增 `run-public-cash-batch1-local.cjs`，`leakedVolumes: 0`） |
| shared-domain 单测 | `pnpm --filter @jiangkong/shared-domain test` | **通过**（38 套件，301/301 通过） |
| API 定向单测回归 | `pnpm --filter @jiangkong/api exec jest --runInBand src/operating-ledger/operating-ledger.service.spec.ts src/spot-procurement/spot-procurement-operating-source.adapter.spec.ts src/expense-claim/expense-claim.service.spec.ts src/spot-procurement/spot-procurement-payment.service.spec.ts` | **通过**（4 套件，238/238 通过） |
| Web Admin 定向单测回归 | `pnpm --filter @jiangkong/web-admin exec vitest run`（受影响费用/零采/采购套件，含新增 Batch 1 结构单测 4 项） | **通过**（20 套件，214/214 通过） |
| API 类型检查与规范 | `pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint` | **通过**（0 错误） |
| Web Admin 类型/规范/UI 治理/清单检查 | `pnpm --filter @jiangkong/web-admin typecheck && pnpm --filter @jiangkong/web-admin lint && pnpm --filter @jiangkong/web-admin check:ui && pnpm inspect:release-manifests` | **通过**（0 错误，705 wrappers / 394 actions / 0 blockers / 808 routes / 0 unclassified） |
| 中文业务语言检查 | `pnpm check:business-language` | **通过** |
| 前后端生产构建 | `pnpm --filter @jiangkong/api build && pnpm --filter @jiangkong/web-admin build` | **通过** |

## 未覆盖边界与说明

- 本机一次性 PG16 验证脚本采用「前 275 条分阶段基线 + 跳过 49 条仅依赖离线归档安装器门禁的合同归档/已签结算历史迁移 + 原样回放其余 42 条尾部迁移直至第 366 号」的口径（与仓库内 `run-line-a-real-db-local.cjs` 一致），所有涉及费用、零采、资金账户、公共现金、综合采购与经营账的迁移均完整原样执行。
- 生产环境（`jgzg-prod`）已安装 Task16 适配器触发器（`prepared = true`），第 366 号迁移已同时覆写 `prepared = true` 与 `prepared = false` 双分支；推送并提 PR 后将由 GitHub CI 跑完整门禁与浏览器/文书回归。
- 本轮未执行任何远程推送、PR 合并或腾讯云生产服务器（`jgzg-prod`）写入操作，`PROGRESS.md` 保持未改动，等待所有者明确确认后推进。
