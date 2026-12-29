# 出纳三项高频工作流升级（互转按项目合并批次、作废未付余额/整单作废、待付款优先级排序）（T1 主回执）

- **日期**：2026-12-29
- **分支**：`feat/cashier-transfer-batch-void-priority`（已合并同步最新 `origin/main` = `4c4af7b079cf6e380f3770eac1737fb969c02608`，含 PR #1006 `PR-S13` 与 PR #1008）
- **实测代码候选 SHA**：`cb5907eedb614b86f8302d46d650e4ef4a8e012d`（本回执提交紧随该候选 SHA，无代码改动）
- **自动计算分档**：`T1`（`pnpm verify:verification-tier:local` 触发数据库迁移、Schema 与资金/付款核心路径）
- **数据库迁移**：新增 **1 个迁移（#425）** `services/api/prisma/migrations/20261229010000_cashier_transfer_batch_merge_void_and_priority/migration.sql`
  - 终端迁移 SHA256：`2044f808f1ea317047e023063016215fdc6ab2cd682b5104df8f2e0838490f8c`
  - `CANDIDATE425` 账本哈希：`787e91b5d4c19734b7fb2b5a1dc9eb2201c826145f2769d02ceafa87ea5db97f`
  - 已同步全部迁移基线清单（`database-dynamic-gate-manifest.json`、`dynamic-gate-353.cjs`、`local-staged-tail-qualification.cjs`；完整保留 PR #1006 下线的旧融资额度动态门规格并兼容 #425 基线：`425` 目录 0 漂移，`manifestValid: true, pendingFiles: 85, pendingTests: 464, remainingFiles: 0`）及最小权限角色授权（`jiangkong_runtime` / `jiangkong_backup_reader`）。
- **生产触碰**：**0 次**（仅功能分支与一次性隔离 PostgreSQL 16 容器验证，未合入 `main`、未触碰 `jgzg-prod`、生产库或腾讯云 COS）

## 一、三项业务需求交付清单

### 1. 公司互转实付：同项目 / 同归属资金来源批次合并选择与合并落账
- **背景**：转出账户下同一项目或统筹池存在多笔历史来源批次时，出纳登记实付需逐笔拆填金额。
- **实现**：
  - 后端 `CompanyTransferRegisteredExecutionService` 新增 `availableSourceGroups`（按 `project` / `pending` / `company_daily` 汇总同归属可用余额）与 `projectAllocations` 参数；加锁事务内按原批次确定性 FIFO 扣减底层批次，并在转入账户将同归属合并为 1 条 `FundAccountSourceBatch`（混合已登记/待补来源的同项目 `storage` 批次自动以 `sourceStatus='pending', sourceName=NULL` 落账），同时在 `RegisteredCompanyTransferExecutionAllocation` 完整保留逐笔扣减与冲销溯源。
  - 迁移 #425 放开 `RegisteredCompanyTransferExecutionAllocation.receivedSourceBatchId` 内联唯一约束为普通索引（`RegCompanyTransferExecAlloc_receivedBatchId_idx`），升级 `jg_registered_company_transfer_execution_check()`、`jg_registered_company_transfer_reversal_check()`、`jg_company_transfer_original_used()` 与 `guard_company_transfer_original_reservation()`（严守同项目/同归属守恒，继续拦截 `storage` 跨项目混并、禁止结清后再冲销，并在还款单作废未付余额后释放原借款还款额度）。
  - 前端 `CompanyTransferPage.vue` 默认展示「按项目合并选择」，同时保留「展开按原始明细批次选择」切换开关。

### 2. 实际支付小于申请金额作废剩余 + 已批未付（0 实付）整单作废（全站 7 类待付业务）
- **权限与安全规则（方案 A）**：
  - 公司账户支付单由出纳（`finance_staff`）或财务主管（`finance_director`）办理，公共现金单由公共现金保管人（`comprehensive_director`）或财务主管（`finance_director`）办理；会计、经办、项目经理及纯技术管理员禁止越权。
  - 所有作废操作均要求必填原因（2–500 字）+ 本人当前登录密码二次确认，写双审计日志（领域动作 + `payment.remaining_voided`），自动清理失效的待付款优先级记录、将待发短信队列状态置为 `dead`（`DutyNotificationOutbox`），并向申请人与财务主管推送铃铛知会（不虚增待办红点）。
  - 费用/无合同付款及零星采购直付作废项目未付金额时，自动追加负向 `OperatingFact(entryKind: "correction", sourceBusinessId: "<id>:void_remaining")` 冲减经营台账成本与应付，并升级 `validateOperatingFactReferences()` 兼容未指定成本承担公司的项目费用冲正与重放、`guard_general_procurement_payment()` 释放 `ActualPurchaseBatch` 占用额度；公司日常费用报表（`FinanceReportsService`）同步扣减 `voidedRemainingAmountCents` 及退款；已按实结清的记录禁止再冲销历史实付，确保账目闭环。
- **覆盖全站 7 类待付单据 + 双入口 UI**：
  - 覆盖：费用报销/无合同付款/员工备用金（`ExpenseClaim`）、合同付款（`PaymentRequest`）、零星材料付款（`SpotProcurementPayment`）、待补合同暂付款（`TemporaryContractAdvance`）、公司互转 V2（`CompanyTransfer`）、垫资本金归还（`RegisteredPrincipalReturnApplication`）、对外出借审批单（`OutboundLoan`）。
  - 前端公共组件 `JgVoidRemainingPaymentDialog.vue` 与 `JgVoidRemainingAfterPayField.vue`（严格遵循 TDesign + `--jg-*` 规范）：
    1. **登记实付同步结清**：实付金额小于剩余待付时，表单内直接勾选「按本次金额结清，同时作废剩余未付 ¥X.XX」一步完成；
    2. **独立作废按钮**：详情页/台账提供「作废待付单 / 作废剩余未付」独立按钮，直接处理 ¥0.02 尾差或 0 实付整单作废。

### 3. 待付款三档优先级标记与共享排序（优先付 / 正常 / 可暂缓）
- **实现**：
  - 迁移 #425 新增 `PaymentQueuePriority` 表（`urgent` / `normal` / `deferred` + 200 字内选填说明），授予 `jiangkong_runtime` 读写与 `jiangkong_backup_reader` 只读。
  - 新增 `PaymentQueuePriorityModule`（`PUT /payment-queue-priorities` + `GET /payment-queue-priorities/capability`），授权出纳（全局或项目级）、财务主管、公共现金保管人（限公共现金单）、董事长与总经理标记，记审计并主动失效首页只读缓存。
  - 首页「待我处理」（`HomePage.vue`）与「资金办理工作台」（`FundsWorkbenchPage.vue`）共用后端持久优先级，默认按「优先付最前 → 正常 → 可暂缓沉底」排序，并提供「全部优先级 / 只看优先付 / 隐藏可暂缓」快捷筛选；可点击标签通过 `JgPaymentPriorityControl.vue` 一键调整并写备注。

## 二、4 路独立复审整改与集成验证修复汇总

在初版实现（`574d3012f`）基础上，开展了 4 路独立安全/账务/前端/迁移审查与二次核验，并完成联合集成回归：

1. **数据库迁移 #425、互转合并落账与垫资本金归还轨道（`8d7673845`、`09daf9dbd`）**：
   - 修复迁移 #425 删除 #397 内联 `UNIQUE(receivedSourceBatchId)` 约束、混合 `known`/`pending` 来源合并落账、`OutboundLoan` 放款上限触发器与 `backfill` 分支、`validateOperatingFactReferences()` 未指定成本承担公司冲正、`guard_general_procurement_payment()` 批次占用释放、`TemporaryContractAdvance` 0 实付 `abandoned` 校验、`RegisteredPrincipalReturnApplication` 列级 `UPDATE(closedShort*)` 授权与列表序列化。
2. **后端 7 域作废未付余额/整单作废轨道（`ebe415678`、`1455108c0`）**：
   - 补齐经营台账冲正重放（含未指定成本承担公司、独立作废重放、债务主体一致）、公司费用报表退款与作废扣减口径、待发通知队列取消（`pending -> dead` 与付款轮次绑定）、跨通道权限守卫与全额抵扣恢复幂等校验。
3. **优先级、首页与资金办理工作台轨道（`853634fb9`）**：
   - 全部 8 项审校发现闭环（公共现金待付结构化判定、工作台/首页排序与筛选一致性、权限与缓存失效单测覆盖）。
4. **前端 7 域作废双入口与 4 位小数精度轨道（`cbc783878`、`d178d9857`）**：
   - 修复全站 4 位小数精度输入与校验、切单/提交后表单状态重置、无权限隐藏同步作废勾选、`CompanyTransferPage` 条件渲染链与作废状态展示。
5. **联合集成全检捕获并修复的 3 项阻断（`0ea6e7ec9`）**：
   - **后端运行时循环依赖**：将 `workItemIsPublicCashPayable` 迁移至 `services/api/src/me/work-item-notice-order.ts`（并由 `me.service.ts` 兼容再导出），消除 `me.service.ts <-> principal-return-work-items.ts` 循环依赖。
   - **全站页面动作只读证明**：在 `scripts/lib/whole-site-page-action-manifest.mjs` 的 `proveReadOnlyPaymentRecovery` 中补全 `recoveryProof` / `registeredPaymentFingerprint` 新增纯函数调用闭包（`payment-outbound-loan-offset.ts`、`decimal-money.ts`、`money-storage-range.ts`），同步刷新 `web-api-wrappers.json` 与 `web-page-actions.json`。
   - **真实 PG16 触发器 PL/pgSQL 字段绑定缺陷**：真实 PG16 实测捕获 `jg_registered_principal_return_immutable()` 将 `TG_TABLE_NAME = 'RegisteredPrincipalReturnApplication'` 与 `NEW."revision" = OLD."revision" + 1` 并列在同一 `IF` 条件导致更新 `RegisteredPrincipalReturnPayment`（无 `revision` 列）直接报错 `record "new" has no field "revision"`；改为按 `TG_TABLE_NAME` 分层嵌套 `IF / ELSIF`，并在真实 PG16 同时实测未结清正常冲销通过 + 结清后冲销被 `principal_return_reversal_blocked_after_short_close` 拦截。
6. **合并同步最新 `origin/main`（PR #1006 `PR-S13` + PR #1008，`cb5907eed`）**：
   - 干净合入 `origin/main` (`4c4af7b07`)：100% 保留 PR #1006 对 `project-funding` / `ProjectFinancingQuota` / 旧非实名 `/payments/:id/executions` 的下线收敛、统一锁序（`Project -> ExpenseClaim -> RegisteredFundAccount`）及动态门基线调整，同时 100% 保留本次 3 项出纳升级（互转按项目合并批次、7 域作废未付余额/整单作废、待付款优先级）与全部复审修复；刷新全站 4 份发布清单与对应单测夹具，并完成全量门禁复验。

## 三、验证命令与实测结果（候选 SHA `cb5907eedb614b86f8302d46d650e4ef4a8e012d`）

| 门禁类别 | 执行命令 | 实测结果 |
| --- | --- | --- |
| 变更分档 | `pnpm verify:verification-tier:local` | 自动判定 **T1**（124 文件变更，含数据库迁移 + 资金核心链路） |
| 迁移基线与动态门清单 | `pnpm check:migration-baseline && node services/api/prisma/run-database-dynamic-gate-local.cjs --validate-manifest` | 基线 **425** 零漂移（`2044f808...`），**`manifestValid: true`, 85/85 文件、464/464 用例（`ciEligible: 31 组 / 83 文件 / 462 用例`）、`remainingFiles: 0`** |
| CI 编排与架构单测 | `pnpm test:ci-orchestration` | **268/268 通过**（含 `check-architecture-boundaries.test.mjs` 与 `run-database-dynamic-gate-local.test.cjs`） |
| 业务归零工具自检 | `node services/api/scripts/business-zeroing-tool.test.cjs` | **75/75 通过**（含新增 `PaymentQueuePriority` 保护策略） |
| 架构边界与中文语言 | `pnpm check:architecture-boundaries && node scripts/check-business-language.mjs` | **1,656 文件 0 新增违规**，中文业务语言检查通过 |
| 后端 Schema 与静态构建 | `pnpm --dir services/api exec prisma validate && prisma generate && NODE_OPTIONS=--max-old-space-size=8192 pnpm --filter @jiangkong/api build && typecheck && lint && check:business-errors` | **0 错 0 告警**，1,092 文件业务错误规范通过，生产构建通过 |
| 后端 14 域全量单测 | `services/api` 下 `payment / expense-claim / spot-procurement / temporary-contract-advance / company-transfer / fund-account / outbound-loan / loan-ledger / finance-reports / funds-workbench / me / payment-queue-priority / payment-plan / operating-ledger` 非 `.pg.` 单测 | **209 passed, 2 skipped (211 suites), 2,667 passed, 2 skipped (2,669 tests)**（14.62s） |
| 前端静态质量与构建 | `pnpm --dir apps/web-admin run typecheck && typecheck:e2e && lint && check:ui && build` | **0 错 0 告警**，317 文件 UI 治理 0 违规 0 棘轮超限，Vite 生产包构建成功 |
| 前端全站单测 | `pnpm --dir apps/web-admin exec vitest run` | **491/491 文件通过，3,324/3,324 用例通过**（26.94s） |
| 全站发布清单 | `pnpm inspect:release-manifests --skip-build` | **889 路由、771 包装（834 绑定）、602 页面动作（0 阻塞）、路由用途 889/0 未分类、用户可填入口 ready（587 业务/12 技术/0 阻塞）、POL-21 15/15、POL-23 ready、合同变更权限 34/19、全站能力矩阵 889/0 阻塞、0 漂移** |
| 浏览器 P0 冒烟门 | `CI=true pnpm --filter @jiangkong/web-admin test:e2e:p0`（结束后已清理 report/results） | **20 passed, 2 skipped, 0 failed（22.2s）** |
| 真实隔离 PG16 #1（最小权限角色） | `node services/api/prisma/run-runtime-role-grants-local.cjs` | **PASSED（7.49s，`candidateSha: cb5907eed...`，`runtimeSuperuser: false`，89 函数 0 漏授，34 活调全过，`cleanupVerified: true`）** |
| 真实隔离 PG16 #2（审批中心与首页 HTTP） | `node services/api/prisma/run-issue420-approval-center-local.cjs` | **PASSED（3/3，11.77s，`candidateSha: cb5907eed...`，`worktreeClean: true`，387 表）** |
| 真实隔离 PG16 #3（迁移 #425 升级路径 + 触发器/约束/列级 ACL） | 一次性 `postgres:16` 容器先显式还原真实 pre-#425 结构、约束与触发器（#397 内联 `UNIQUE(receivedSourceBatchId)`、`20261106010000` `FundAccountSourceBatch` CHECK、#399 `jg_outbound_loan_disb_cap_check`、#419 `OutboundLoan_mode_tuple_chk`、#342/#348/#367 `validateOperatingFactReferences`、#420 `guard_general_procurement_payment`、#418 `jg_registered_principal_return_immutable` 与列级授权、`20261118211500` `guard_company_transfer_original_reservation`、`DutyNotificationOutbox_status_check`），再两遍幂等执行迁移 #425 原文，并以非超管 `jiangkong_runtime` 与 `jiangkong_backup_reader` 活测全部 14 项约束/触发器/列级权限与正反向冲销场景 | **PASSED（14/14 项全过，5.92s，`runtimeSuperuser: false`，`cleanupVerified: true`）** |
| Docker 清理核验 | `docker ps -a` | 本轮新建全部一次性容器及匿名卷 **0 残留**（未触碰既有无关容器） |

## 四、未覆盖边界与下一步

1. **推送与建 PR（暂不合并、不碰生产）**：获业务所有者确认后推送 `feat/cashier-transfer-batch-void-priority` 并创建面向 `main` 的 PR（声明 `验证分档: T1`），等待 PR CI 门禁与业务所有者审查确认合并。
2. **合并后门禁**：PR 合入 `main` 后，须按 `AGENTS.md` 持续盯绿 `main` 全量 CI（含远端完整 425 迁移重放、PostgreSQL 16 核心门禁与全量后端分片单测）。
3. **生产上线**：涉及 `jgzg-prod` 数据库执行迁移 #425 与前后端发布时，须先完成上线前全库备份并获业务所有者单独确认后再实施。
