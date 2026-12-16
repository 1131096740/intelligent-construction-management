# 2026-12-16 已入账合同实付金额更正与退款 + 历史合同简易接管历史已付/已收更正（迁移 #405）T1 验证回执

- **日期**：2026-12-16
- **验证分档**：`T1`（自动触发：数据库迁移 `#405`、Prisma Schema、资金账户/付款/合同接管/审批路径）
- **联合集成分支**：`feat/payment-and-takeover-paid-correction`（合入最新 `origin/main` @ `48bb49939`）
- **整合来源分支**（均经 `verifier` 独立只读审阅与门禁复跑判定 PASS）：
  - `feat/payment-execution-correction`（`payment-corr` @ `04402124b`，含迁移 `#405`、实付更正/退款后端与前端闭环、北京时间展示修复）
  - `feat/takeover-paid-correction`（`takeover-corr` @ `46b3d316d`，零迁移、历史合同简易接管历史已付/已收金额更正与经营总账重放闭环）
- **数据库迁移基线**：`404` → **`405`**（新增 `20261216190000_payment_execution_correction_rejection`，SHA256 `3abf3ea0d2547635f80861e477c93c3f1efd4795ad74032cd042838c712bb9a4`）

## 1. 改动范围摘要

### 1.1 已入账合同实付金额更正 & 退款登记（含迁移 #405）
1. **数据库与迁移 `#405`（`20261216190000_payment_execution_correction_rejection`）**：
   - 向后兼容扩展 `PaymentExecutionCorrection` 支持 `pending_confirm -> confirmed | rejected`（新增 `rejectedByUserId`、`rejectedAt`、`rejectionReason`、`rejectionKey`）。
   - 保留单笔实付仅允许一条待复核更正的局部唯一索引 `PaymentExecutionCorrection_one_open_idx`（`WHERE status = 'pending_confirm'`），更新状态互斥 CHECK 约束与终态不可变/永久禁删触发器 `jg_payment_execution_correction_guard()`；同步刷新 `services/api/prisma/database-dynamic-gate-manifest.json`（405）。
2. **后端资金、权限与不变量加固**：
   - 修复 `openingTreatment === "included"` 实付更正确认不改动当前资金账户余额。
   - `PaymentCorrectionService.request()` 前置校验已退款下限、最早退款日、0 元全额抵扣对外出借禁改金额、待复核余额更正拦截、按 `balanceRegistrationId.version` 跨已确认 `kind='correction'` 盘点拦截及可用余额校验。
   - 严格区分资金账户与复核权限：对公账户发起更正/登记退款仅限 `finance_staff | finance_director`；公共现金（`public_cash`）仅限在任具名保管人 `comprehensive_director`；更正确认/驳回仅限全局 `finance_director`（确认公共现金更正不被保管人校验误拦，自审强制 `selfReviewReason` + 登录密码）；`FinancialCorrectionEntryService` 移除 `finance_accountant` 写入权限（会计全程只读）；写操作幂等重放先鉴权并校验原操作人一致。
   - `PaymentRefundService` 在存在未冲销 `PaymentExecutionOutboundLoanOffset` 时严格按实际现金打款扣减抵扣额控制现金退款上限（0 元全额抵扣禁现金退款）；仅拦截 `pending_review` 余额更正，允许历史已确认盘点后正常退款；随单 `BankFeeRegistration` 不自动冲销，在 `capability` 中提供只读提示与直达 `/资金账户/银行扣费/:id` 链接。
   - 新增 `POST /payment-financial/corrections/:correctionId/rejection` 与 `GET /payment-financial/corrections/pending`；`PaymentReadService.executionCoverages` 展示更正后有效金额与日期；首页待办与审批中心直达 `/付款管理/:paymentRequestId?tab=execution&correctionId=:id` 并兼容 `rejected` 状态。
3. **前端闭环**：
   - 完善 `payment-financial.api.ts` 与 `src/lib/payment-financial.helpers.ts`，新增 `PaymentExecutionCorrectionRefundPanel.vue`（TDesign Vue Next + `--jg-*` + `SensitiveActionDialog` + `formatBeijingDateTime` + 服务端能力守卫）并挂入 `PaymentDetailPage.vue` 付款执行标签页，支持 `?tab=execution&correctionId=` 定位与父页联动刷新；在 `FinancialCorrectionEntryPage.vue` 顶部新增财务主管待复核实付更正清单直达入口。

### 1.2 历史合同简易接管已入账后历史已付/已收金额更正（零迁移）
1. **复用 `ContractTakeoverCorrection`（零 Prisma 迁移）**：
   - 以 `schemaVersion=1`、`correctionType="simple_opening_paid"`、`correctionScope="historical_payment"`、`correctionOperation="correction"`、`status="submitted"|"confirmed"|"rejected"` 承载申请、复核通过与驳回留痕；依据附件必填并经 `assertCanBindPrivateFileInTransaction` 强制本人上传与跨表独占锁。
2. **权限、资金与额度/经营总账不变量（Serializable + 行锁）**：
   - 上传/发起仅限 `finance_staff | finance_director`（`finance_accountant` 全程只读，`super_admin` 禁写）；复核通过/驳回仅限 `finance_director`，通过必验登录密码、自审必填 `selfReviewReason`、驳回触发 `IndependentRejectionNotificationService`；所有鉴权、项目可见性与角色读取均绑定事务 `tx`，幂等重放先鉴权并校验原发起/复核人一致（阻断跨项目越权重放）。
   - 绝不动系统当前银行资金账户余额/流水（`included_in_opening`）；固定总价硬拦 `新历史已付 + 系统内已付/在途 <= 合同总额`；结算类硬拦 `HT-OPEN.paidAmountCents + normalDelta + 期初结算在途 <= payableAmountCents` 且 `>= 0` 并同步重算 `HT-OPEN.status`；历史预付账户硬拦 `balanceCents + advanceDelta >= 0` 并写入正数 `ContractTakeoverBalanceEntry(entryKind='correction')`；同步更新 `ContractTakeover` 与 `ContractVersion.draftData.simpleTakeover.historicalPaidYuan`。
   - `ContractTakeoverHistoricalPaymentOperatingSourceAdapter` 补齐原 `simple-opening-paid:<takeoverId>` 扣回已生效更正差额及 `simple-opening-paid-correction:<correctionId>` 读取与投影（覆盖表内/表外结算类、通用类含原为 0 首次调增、对上合同），经 `OperatingSourceReplayService.compareProject()` 零差异核验。
3. **前端闭环**：
   - 新增 `SimpleTakeoverOpeningPaidCorrectionPanel.vue` 挂入 `ContractTakeoverPage.vue` 步骤 2，列表页展示 `待复核已付更正` 提示并支持首页待办 `/历史合同接管?takeoverId=<id>` 直达。

## 2. 真实隔离 PostgreSQL 16 验证证据

- **环境**：本地一次性 `postgres:16` 容器（`--pull=never`，仅 `127.0.0.1` 回环；验证结束后自动/强制 `docker rm --force --volumes` 清理）。
- **迁移 `#404` 原样重放**：在 pre-404 表结构 + `20261129022000` 之上原样执行 `services/api/prisma/migrations/20261216190000_payment_execution_correction_rejection/migration.sql`，确认新列、CHECK 约束、局部唯一索引与触发器全部安装成功（`MIG404_VERBATIM_REPLAY_OK`）。
- **实付更正与退款 PG16 套件**：`pnpm verify:issue400-financial-correction:local` -> `ISSUE400_RECEIPT status=PASSED`（覆盖对公与公共现金跨岗隔离、驳回解锁重提与数据库终态防篡改触发器、期初已含不动余额、跨盘点拦截、盘点后正常退款、对外出借抵扣现金退款上限、自审原因强制与并发锁）。
- **简易历史合同接管更正 PG16 套件**：`pnpm verify:contract-simple-takeover:local`（6/6 PASS）及 `simple-takeover-opening-paid-correction.pg.spec.ts` PASS（覆盖表内结算类调增/调减/HT-OPEN 状态/历史预付、通用类原为 0 自审、对上合同、跨项目 `finance_director` 重放越权 403/异人 409、文件独占复用拦截、驳回重提、零资金流水变动与 `OperatingSourceReplayService.compareProject()` 零差异）。
- **Docker 残留核验**：`pnpm verify:docker-cleanup:local` -> `{"checked":65,"preExistingVolumesPreserved":13,"leakedVolumes":0}`。

## 3. 联合集成分支验证结果

在联合分支 `feat/payment-and-takeover-paid-correction` 合并两条线并重新刷新 5 个全站清单后实跑：

| 检查项 | 结果 | 详情 |
| --- | --- | --- |
| 后端联合 Jest 回归（36 套件） | PASS | `853 passed`（覆盖 `src/payment/`、`src/contract-takeover/contract-simple-takeover*`、`contract-takeover-operating-source.adapter`、`payment-refund-projection*`、`independent-pending-work-items`、`navigation-badge-counts`、`independent-approval-progress.sources`） |
| 前端联合 Vitest 回归（21 文件） | PASS | `229 passed`（覆盖 `src/pages/payments/`、`src/pages/corrections/`、`registered-payment-execution.api`、`simple-takeover-opening-paid-correction`、`contract-takeover.*`） |
| 全仓 Typecheck | PASS | `NODE_OPTIONS=--max-old-space-size=8192 pnpm typecheck`（`shared-domain`、`api`、`web-admin` 均 0 错误） |
| 全仓 Lint | PASS | `pnpm lint`（`shared-domain`、`api`、`web-admin` 均 0 错误） |
| Web Admin UI 治理检查 | PASS | `pnpm --filter @jiangkong/web-admin check:ui`（全站 311 个模板/样式文件，0 违规、0 棘轮超限） |
| 数据库迁移基线检查 | PASS | `pnpm check:migration-baseline`（`expectedDirectoryCount: 405`，`terminalMigration: 20261216190000_payment_execution_correction_rejection`，`drift: []`） |
| 业务语言 / 架构边界 / 英文错误门禁 | PASS | `check:business-language`、`check:architecture-boundaries`（0 新增违规）、`api check:business-errors` 通过 |
| 全站清单与能力矩阵（`--check --require-ready`） | PASS | `990 routes`、`892 wrappers / 977 bindings`、`563 actions / 0 blockers`、`0 unclassified`、`capability-matrix 0 blockers` 全部 READY |
| 变更分档校验 | PASS | `pnpm verify:verification-tier:local` 自动计算 `T1` |

## 4. 未覆盖边界与后续提醒

- 本回执覆盖联合集成分支本地验证与隔离 PG16 实测；GitHub PR CI 门禁与合入 `main` 后的全量 `main` CI 将在 PR 阶段执行。
- 生产服务器与生产数据库未作任何写入；`PROGRESS.md` 待 PR 合并及正式上线确认后再统一更新。
- 若主工作区未合入迁移 `20261216180000_self_operated_general_contractor` 先于本分支合入 `main`，由于本迁移时间戳 `20261216190000` 在其之后无顺序冲突，rebase `origin/main` 后执行 `pnpm sync:migration-baseline` 将基线目录数更新为 `405` 即可。
