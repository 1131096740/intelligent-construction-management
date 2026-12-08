# Issue #589 T1 验证回执（第 9 批第 1 步：费用资金通知服务统一接入轮询基类）

- **关联单据**：#589（父单 #510）
- **候选提交**：`ef518277b2b69dd60563c209ef6f6d724e1f3fe2`（本回执随其后提交）
- **验证分档**：`T1`（由 `pnpm verify:verification-tier:local` 自动计算，因涉及 `expense` 资金/状态/权限关键词路径）
- **改动规模**：2 files changed, `+287 / -24`（`services/api/src/expense-claim/expense-claim-funding-notification.service.ts` 净减 10 行重复轮询与兜底样板代码；`services/api/src/expense-claim/expense-claim-funding-notification.service.spec.ts` 新增 273 行轮询生命周期、门禁、并发重入与 `afterCommit` 异常兜底单测）。

## 重构范围、基类接入与 AST 保留边界

1. **接入 `DutyNotificationPollingBase`（`services/api/src/approval/duty-notification-polling.base.ts`）**：
   - 将 `ExpenseClaimFundingNotificationService` 由直接实现 `OnModuleInit, OnModuleDestroy` 改为 `extends DutyNotificationPollingBase`，通过 `super(prisma, sms)` 复用基类 `protected readonly prisma`、`protected readonly sms` 与 `protected readonly logger`。
   - 移除手写重复字段与生命周期钩子（`timer`、`logger`、`onModuleInit()`、`onModuleDestroy()`），改为实现 `protected runPollingTick(): Promise<void>` 调用 `this.reconcilePendingApprovalDuties()`。
   - 保留 `public async reconcilePendingApprovalDuties()` 对外入口及全部现有并发/分页/容错语义（`approvalReconcileBusy` 重入守卫、`approvalCursor` 游标分页、`catch` 中文告警与 `finally` 中必跑 `afterCommit()` 且保证复位 `approvalReconcileBusy = false`）。
   - 将 `afterCommit()` 内的两段重复 `try/catch` 重构为依次调用 `await this.runAfterCommit(...)`，保留原中文告警文案（`"费用资金办理通知暂未完成，保留记录以供核对"` 与 `"费用审批通知暂未完成，保留记录以供核对"`），并保持 `kind`（资金办理）与 `approvalKind`（费用审批）之间的异常相互隔离。
2. **AST 权限证明保留边界（`approvalSmsAuthorityIsProven`）**：
   - 严格保持 `approvalStatus`、`retryApproval`、`approvalNoticeAccess`、`currentApprovalMessage`、`lockDuty`、`noticeAccess`、`notificationStatus`、`retry` 与 `currentMessage` 的方法签名与方法体完全不动。
   - `scripts/lib/whole-site-page-action-manifest.mjs` 中的 `approvalSmsAuthorityIsProven` 静态 AST 校验一次通过：全站 8 项发布清单 0 阻塞、0 清单漂移。
3. **单测补齐情况（`services/api/src/expense-claim/expense-claim-funding-notification.service.spec.ts`）**：
   - 保留全部 3 项既有核心业务单测不动。
   - 新增 6 项聚焦单测覆盖：测试环境/禁用连接/短信不可用门禁不启动定时器；生产环境立即首轮同步 + 60 秒 `.unref()` 轮询 + `onModuleDestroy()` 清理定时器；`findMany` 失败时打印告警、仍在 `finally` 执行 `afterCommit()` 并复位 `approvalReconcileBusy`；`afterCommit()` 中首段派发失败仍继续派发次段审批通知且两段异常独立兜底不外抛；`reconcilePendingApprovalDuties()` 并发重入拦截。全量 `9/9` 用例通过。

## 执行命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| Prisma Client 生成 | `pnpm --filter @jiangkong/api exec prisma generate` | PASS（Prisma Client v5.22.0 生成成功） |
| 类型检查 | `pnpm --filter @jiangkong/api typecheck` | PASS（`@jiangkong/shared-domain` 与 `@jiangkong/api` `tsc --noEmit` 0 errors） |
| 代码规范 | `pnpm --filter @jiangkong/api lint` | PASS（`eslint src --ext .ts` 0 errors） |
| 生产构建 | `pnpm --filter @jiangkong/api build` | PASS（`nest build` + `postbuild` clean） |
| 通知、费用报销与构建纯度单测 | `pnpm --filter @jiangkong/api exec jest --testPathPattern '(notification\|duty-notification\|expense-claim\|dist-build-purity).*\.spec\.ts$'` | PASS（41 passed, 10 PG-only skipped / 51 total suites；319 passed, 79 skipped / 398 total tests；其中 `expense-claim-funding-notification.service.spec.ts` **9/9** 通过） |
| 全站 8 项发布清单与 AST 核验 | `pnpm inspect:release-manifests --skip-build` | PASS（**8/8 READY**：838 routes，736 wrappers / 820 bindings，424 actions，0 blockers，0 manifest diffs） |
| 变更分档检查 | `pnpm verify:verification-tier:local`（及显式 `--files` 检查） | PASS（命中 `expense` 关键词，自动评估为 **`T1`**，与 PR `验证分档: T1` 声明一致） |
| 一次性 PG16 F11 随机资金状态机 | `pnpm verify:f11-state-machine:local` | PASS（`runId=cdf1d717-07e8-4869-bc25-fb30edbb986c`，`runs=40`，`invariantChecks=374`，2/2 PG specs passed，`cleanupOutcome=removed_verified`） |

## 未覆盖边界

- 本次重构仅限于 `ExpenseClaimFundingNotificationService` 的轮询生命周期与 `afterCommit` 派发封装，未修改任何 HTTP 路由、权限规则、短信通知文案、数据库 Schema/迁移、前端代码、全站清单 JSON 或门禁脚本。
- 严格遵循生产保护要求，**未触碰生产服务器（`jgzg-prod`）、生产数据库及腾讯云 COS**。
