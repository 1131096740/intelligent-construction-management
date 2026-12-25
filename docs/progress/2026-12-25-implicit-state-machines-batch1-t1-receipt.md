# 全应用隐式状态机治理第一批止血（T1 验证回执）

- 日期：2026-12-25
- 分支：`fix/implicit-state-machines-batch1`
- 代码基线：`main` @ `bee3e8e83`
- 代码候选 SHA：`e891f4657`（`e891f465703c2c0dbc418955588448ba97c4644a`，37 files changed, +3259/-129；本回执文件随后以独立文档提交追加）
- 验证分档：`T1`（触及 `payment`、`settlement`、`expense-claim` 等资金/状态/权限核心路径；无 Prisma Schema 或 SQL 迁移改动）
- 关联 Issues：Closes #916（Part of #915）

## 业务目标与范围

围绕全应用隐式状态机治理路线（#915）第一批 P0/P1 止血项（#916），在不改变既有业务口径与安全底线的前提下，收口 6 组后端资金容量/状态守卫与前端锁屏/草稿/并发竞态缺陷，并针对 2 处容易被误改的既有不变量完成源码与规格核验后显式固化回归测试。

## 6 组代码改动摘要（基于 `bee3e8e83` 线性合入）

### 后端（API）
1. **付款/结算容量口径、余款撤回状态与归档确认动作对齐**（`f1514e8aa`，12 files, +435/-25）
   - `services/api/src/settlement/signed-settlement-payment-basis.ts`、`services/api/src/settlement/settlement-read.service.ts`：统一剔除 `draft`、`approval_rejected` 等非占用状态，避免驳回或草稿单据虚增结算已申请金额、导致可付余额误报 `exhausted`。
   - `services/api/src/payment/affiliate-contract-payment-capacity.ts`：`paymentRequestOutstandingCents` 改用权威白名单 `SETTLEMENT_CAPACITY_PAYMENT_STATUSES`（补齐原黑名单漏排的 `abandoned`/`draft`/`rejected`），并对齐 `remainingWithdrawnCents > 0n` 释放占用口径。
   - `services/api/src/payment/payment-financial-facts.ts`、`payment-refund.service.ts`、`payment-correction.service.ts`：新增 `effectiveApprovedPayableCents(approvedAmountCents, remainingWithdrawnCents)`，将 `remainingWithdrawnCents` 显式接入 `paymentStatusForNetPaid` 及退款/更正写路径，确保部分实付后撤回余款的付款单在退款或更正后保持 `partially_paid`（不误翻为全额 `paid`，与 F11 不变量 3/4 一致）。
   - `services/api/src/settlement/settlement-read.service.ts`：`confirm_archive` 写动作收口为仅 `pending_archive_confirm` 可用（移除与写守卫矛盾的死别名 `archive_pending`，同时保留旧行只读展示/过滤兼容）。
2. **零应付冲销报销退款保护与暂付款部分实付核销不变量固化**（`a39807bf1`，6 files, +281/-7）
   - `services/api/src/expense-claim/other-project-payment.ts`：`ClaimPaymentCapacity["status"]` 纳入 `offset_completed`，当 `payableCents === 0n` 时固定返回 `offset_completed`（不再误返 `approved_pending_payment` 或 `partially_paid`）。
   - `services/api/src/actual-purchase/actual-purchase-batch.service.ts`：退款准入状态移除 `offset_completed`（与 `ExpenseClaimPaymentRefundService` 一致），杜绝对全额冲销报销单登记现金退款并覆写状态。
   - `services/api/src/temporary-contract-advance/temporary-contract-advance.domain.ts`：保留 `deriveStatusAfterPaymentOrClosure` 既有语义并补充不变量注释与多出口回归测试（详见下节）。
3. **经营接管激活/补偿幂等守卫与项目接管状态前向流转约束**（`06e75ca32`，4 files, +367/-4）
   - `services/api/src/operating-takeover/operating-takeover-coordinator.service.ts`：`activate()` 在 `Serializable` 事务内拦截已放弃（`status === "abandoned"` 或存在 `manifest.abandoned`/`abandoned` 回执）的 manifest；`compensateActivation()` 保留同 `idempotencyKey` 幂等回放，对不同 `idempotencyKey` 重复补偿同一 `activationReceiptId` 按 `causesReceiptId` 抛出 `ConflictException`。
   - `services/api/src/project/project-operating-profile.service.ts`：引入显式 `ALLOWED_TAKEOVER_STATUS_TRANSITIONS` 前向流转表（依据规格 §24.1 保留 `takeover_completed <-> supplemental_review` 补充复核回环），并强制 `takeoverCompletedDate` 完成后不可清空、进入完成态必填。

### 前端（Web Admin）
4. **锁屏 2FA 弹窗状态保持与 `#759` 真锁屏安全底线验证**（`c532e8bbb`，3 files, +251/-7）
   - `apps/web-admin/src/components/JgIdleLockDialog.vue`：修复 `watch(() => [props.visible, props.mode])`，在弹窗持续开启期间（如后台 401 触发 `idle -> session_expired`）不再调用 `resetDialogState()` 清空进行中的 2FA 挑战、验证码与重发倒计时；在 `submitUnlock()` 中锁定 `sessionExpiredMode` 快照保证异常分支一致。
   - 保持 `AdminLayout.vue` 真锁屏卸载视图逻辑不变，并新增 `session_expired` 卸载与跨标签锁屏 2FA 恢复回归测试（详见下节）。
5. **表单草稿并发/孤儿草稿竞态与合同签章归档刷新死锁修复**（`e6e2f8115`，4 files, +733/-52）
   - `apps/web-admin/src/composables/useServerFormDraft.ts`：新增单调 `lifecycleGeneration`/`consumeGeneration`/`restoreSequence` 与 `applyingDraftDepth` 守卫，覆盖能力探测前后与创建后孤儿草稿尽力清理；将 `saveDraft()`/`overwriteWithCurrent()` 改为 `while (inFlightSave)` 串行收敛；共享 `pendingLeavePromise` 修复离开守卫重入。
   - `apps/web-admin/src/pages/contracts/use-contract-signed-archive.ts`：在 `localStorage` 的 `ArchiveIntent` 中向后兼容持久化 `resettable?: boolean`（带 `requestSha256` + `idempotencyKey` 校验），彻底修复 400/409 后刷新页面导致按钮永久锁死的问题。
6. **扫码签名、暂付款详情、版式预览竞态与 PDF 折叠重观察修复**（`e891f4657`，8 files, +1192/-34）
   - `apps/web-admin/src/components/JgSignatureHandoff.vue`、`apps/web-admin/src/pages/temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue`、`apps/web-admin/src/pages/contract-templates/LayoutTemplateEditorPage.vue`：补齐单调代际/请求序号守卫与卸载/切换定时器清理，阻止迟到异步响应或错误覆盖新状态、误停新轮询或破坏表单编辑。
   - `apps/web-admin/src/components/files/ContinuousPdfPreview.vue`：折叠（`expanded = false`）后若仍有未渲染页则在 `nextTick` 重建懒加载观察器；释放文档前等待 `cancelActiveRenders()` 结束并核对挂载/画布身份，避免未捕获拒绝或写入已脱离画布。

## 经规格与代码核验后刻意保留的 2 处既有不变量

1. **`temporary-contract-advance.domain.ts`（暂付款部分实付后 100% 核销保持 `partially_paid`）**
   - 核验依据：`temporary-contract-advance.service.ts`（`detail().canExecute`、`recordExecution()`、`list()` 待付口径）、`TemporaryContractAdvanceDetailPage.vue` 及既有 `#560` 单测均允许在 `0 < paidAmountCents < approvedAmountCents` 且已付部分全部核销（`openBalanceCents === 0n`）后继续执行剩余批准额度；当前 Schema/服务不存在独立“提前结案/撤回余款”接口，且 `computeTemporaryAdvanceBalances` 在 `openBalanceCents === 0n` 时已自动解除逾期拦截。若强行转为 `closed` 并写入 `closedAt`，会阻断合法的后续尾款发放。因此保留原状态判定，补写 JSDoc 注释并新增覆盖全部 3 类核销出口与混合场景的回归测试。
2. **`AdminLayout.vue`（锁屏及会话过期时卸载 `<router-view>` 业务 DOM）**
   - 核验依据：生产已上线提交 `e7f0d29dd`（`#759` / PR `#765`「真锁屏」）明确要求锁屏后从 DOM 彻底卸载业务视图，防止离席时通过 DevTools 查看财务敏感内容；`admin-layout-screen-lock.component.test.ts` 与 `jg-idle-lock-dialog.component.test.ts` 已将该安全不变量固化为硬断言（已保存草稿与当前路由仍保留）。因此不削弱 `AdminLayout.vue` 卸载守卫，仅修复 `JgIdleLockDialog.vue` 弹窗内 `mode` 切换误清空 2FA 状态的缺陷并补充回归测试。

## 验证命令与实测结果（代码候选 `e891f4657`；与初版 `28aa1e07e` 仅差异 `payment-refund.service.spec.ts` 两处测试 `idempotencyKey` 占位字面量以消除 Gitleaks 高熵误报）

| 类别 | 命令 | 结果 | 统计 / 耗时 |
| --- | --- | --- | --- |
| 变更分档 | `pnpm verify:verification-tier:local` | PASS（自动计算 `T1`） | 38 文件（含 16 个 T1 关键词文件） |
| Shared Domain | `pnpm --filter @jiangkong/shared-domain build && pnpm --filter @jiangkong/shared-domain test && pnpm --filter @jiangkong/shared-domain typecheck` | PASS | **47/47 files, 395/395 tests** (0.87s) |
| Backend Jest（全量 7 个受影响领域） | `pnpm --filter @jiangkong/api exec jest --testPathPattern='src/(settlement\|payment\|temporary-contract-advance\|expense-claim\|actual-purchase\|operating-takeover\|project)/' --testPathIgnorePatterns='\.pg(\.diagnostic)?\.spec\.ts$'` | PASS | **165/165 suites, 2437/2437 tests** (17.15s；变更 `payment-refund.service.spec.ts` 复跑 6/6 PASS) |
| Backend 静态与构建 | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck && NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api lint && pnpm --filter @jiangkong/api build` | PASS | 0 errors |
| Frontend Vitest（全部受影响与邻近套件） | `pnpm --filter @jiangkong/web-admin exec vitest run ...`（覆盖 auth/app/lock/draft/contracts/templates/signature/advance/pdf-preview/payments/settlements） | PASS | **107/107 files, 661/661 tests** (7.14s) |
| Frontend 静态与 UI 治理 | `pnpm --filter @jiangkong/web-admin typecheck && pnpm --filter @jiangkong/web-admin lint && pnpm --filter @jiangkong/web-admin check:ui && pnpm --filter @jiangkong/web-admin build` | PASS | `check:ui` 341 files, 0 零容忍违规, 0 棘轮超限；`build` 13.04s |
| 架构与业务语言 | `pnpm check:architecture-boundaries && pnpm check:business-language` | PASS | 1916 生产文件，0 新增违规 |
| T1 真实隔离 PG 16 | `pnpm verify:issue400-financial-correction:local`（`src/database/issue400-financial-correction-refund.pg.spec.ts`） | PASS | **1/1 suite, 1/1 test** (9.41s，本地一次性 `postgres:16` `ce8115080264`，容器与匿名卷均已自动清理无残留） |

## 未覆盖边界与既有基线说明

1. **4 项 `main` 基线既有 PG 16 测试夹具/入口漂移（非本批改动引入，按排障熔断规则未越界修改）**：
   - `pnpm verify:f11-state-machine:local`（`f11-financial-state-machine.pg.spec.ts`）：PR `#846`（`64e7ff4b6`）在 `payment-financial-funding.ts:66` 收紧公共现金账户仅限综合部主管操作后，该既有夹具仍使用财务角色对 `public_cash` 账户发起实付更正，触发 `ForbiddenException`。
   - `pnpm verify:issue403-actual-purchase:local`（`issue403-actual-purchase-batch.pg.spec.ts`、`issue657-actual-purchase-concurrency.pg.spec.ts`）：与上述同一 `#846` 公共现金权限变更冲突，既有夹具以财务角色对 `public_cash` 账户登记退款触发 `ForbiddenException`。
   - `pnpm verify:issue405-other-project-payment:local`（`issue405-other-project-payment.pg.spec.ts`）：旧断言仍期望 `comprehensive_director` 排在 `project_manager` 之前，与 2026-12-23 全流程调整为 `project_manager` 固定第 0 节点后的现行规则漂移。
   - `pnpm verify:payment-approval-concurrency:local`：本地空库 `prisma migrate deploy` 执行至 `20261108220000_contract_archive_v2_authority` 时依赖预置运行时数据库角色，未适配直接空库重放。
   - 建议：将上述 4 个既有 PG 测试夹具同步单独建票治理，不与本批业务止血 PR 混改。
2. **PR 与合并后 `main` CI 补齐**：
   - 完整 PR 质量门禁（含分档自动校验 `Verify change verification tier` 与 `Secret Scan (Gitleaks)`）将在本次 PR 全部追踪至绿灯；合并进 `main` 后按规程继续盯绿全仓 `main` CI（含全量单测、全站清单与 PG 16 核心门禁）。
