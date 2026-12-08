# Issue #577 T1 验证回执（第 8 批：统一 18 份职责通知轮询服务基类）

- **关联单据**：#577（父单 #510）
- **候选提交**：`701964c0ad1dedc7ed49ec7b511b357809e53476`（本回执随其后提交）
- **验证分档**：`T1`（由 `pnpm verify:verification-tier:local` 自动计算，因涉及 `approval` / `contract` / `settlement` / `payment` / `fund` / `transfer` 路径）
- **改动规模**：20 files changed, `+535 / -354`（其中 18 份现有通知服务净减 116 行重复轮询/派发样板代码，新增 `duty-notification-polling.base.ts` 及专属单测 `duty-notification-polling.base.spec.ts` 共 297 行）。

## 统一基类结构与保留边界

1. **共享基类 `services/api/src/approval/duty-notification-polling.base.ts`**：
   - `DutyNotificationPollingBase`：统一封装 `OnModuleInit` / `OnModuleDestroy`、60 秒 `setInterval` + `.unref()`、`NODE_ENV=test` / `SKIP_DATABASE_CONNECT=true` / `canStartPolling()` 门禁、启动即执行一次 `runPollingTick()`、`Logger` 与 `runAfterCommit(warnMessage, work)` 异常兜底。
   - `AuditDutyNotificationServiceBase`：在 `DutyNotificationPollingBase` 之上进一步统一单类型审计待办通知的 `noticeAccess()`、`afterCommit()`、`readAuditNoticeStatus()`、`retryAuditNotice()`。
2. **纳入统一的 18 份冷门通知轮询服务**：
   - 继承 `AuditDutyNotificationServiceBase`（3 份）：`IndependentRejectionNotificationService`、`SettlementArchiveNotificationService`、`SpotPaymentExecutionNotificationService`。
   - 继承 `DutyNotificationPollingBase`（15 份）：`ApprovalTransitionNotificationService`、`CompanyTransferNotificationService`、`ContractBankVerificationNotificationService`、`ContractProxyNotificationService`、`EconomicFinanceNotificationService`、`UpwardAmountNotificationService`、`UpwardReceiptMatchNotificationService`、`ContractDutyNotificationService`、`ContractWorkCompletionNotificationService`、`FundAccountTransferNotificationService`、`FundBalanceReviewNotificationService`（覆写 `canStartPolling()` 保留 `worker.client` 检查）、`FundPrincipalReturnNotificationService`、`GeneralProcurementRequestNotificationService`、`PaymentApprovalNotificationService`、`SpotProcurementApprovalNotificationService`。
3. **刻意跳过与约束边界**：
   - **刻意跳过 `expense-claim/expense-claim-funding-notification.service.ts`**：避免与并行业务分支 `feat/public-cash-payment-and-project-cost` 产生合并冲突。
   - **保留 AST 权限证明方法签名与方法体**：6 份受全站 `whole-site-page-action-manifest` 静态 AST 权限证明约束的通知服务（`approval-transition`、`fund-account-transfer`、`contract-proxy`、`economic-finance`、`upward-amount`、`upward-receipt-match`）保留了精确的 `status`/`notificationStatus`/`retry`/`noticeAccess`/`currentMessage` 方法形态，确保 8 项发布清单 0 阻塞、0 漂移。

## 执行命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `pnpm --filter @jiangkong/api typecheck` | PASS（0 errors） |
| 代码规范 | `pnpm --filter @jiangkong/api lint` | PASS（0 errors, 0 warnings） |
| 生产构建 | `pnpm --filter @jiangkong/api build` | PASS |
| 全量通知单测与构建纯度 | `pnpm --filter @jiangkong/api exec jest --testPathPattern '(notification\|duty-notification\|dist-build-purity)[^/]*\.spec\.ts$'` | PASS（22 passed suites / 139 passed tests，含新增 `duty-notification-polling.base.spec.ts`；6 PG-only skipped） |
| 全站 8 项发布清单核验 | `pnpm inspect:release-manifests --skip-build` | PASS（8/8 READY，808 routes，394 actions，0 blockers，0 manifest diffs） |
| 变更分档检查 | `pnpm verify:verification-tier:local` | T1（与 PR 声明一致） |
| 一次性 PG16 F11 随机资金状态机 | `pnpm verify:f11-state-machine:local` | PASS（`runId=90463488-40b1-4181-a272-a050d6b3d80c`，40 runs，374 invariantChecks，0-cent drift，`cleanupOutcome=removed_verified`） |

## 未覆盖边界

- 本批次为纯后端生命周期与通知派发基类抽取，不修改任何 HTTP 路由、权限规则、通知文案、数据库迁移、前端代码或全站清单，且**未触碰生产环境（`jgzg-prod`）**。
- `expense-claim-funding-notification.service.ts` 留待并行现金业务分支合入后再顺带统一。
