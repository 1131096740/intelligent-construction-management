# 消除 4 个 AuditLog 反推业务状态的显式状态机治理（Issue #917 T1 验证回执）

- 日期：2026-12-25
- 分支：`feat/issue-917-explicit-status-machines`
- 代码基线：`origin/main` @ `cbe91c7eb`（`cbe91c7eb2b92629ddb6ccd2d383c3146e5e4013`）
- 代码候选 SHA：`64e1b3a69`（`64e1b3a69e0074779573ee7c3cf80c8c5576d2dd`，27 files changed, +5345/-797；本回执文件以独立文档提交追加）
- 验证分档：`T1`（触及 Prisma Schema、数据库迁移 `#423`、资金/现金交接/历史费用/结项利润确认状态机与跨模块审批待办读链路）
- 关联 Issues：Closes #917（Part of #915）

## 业务与安全目标

围绕全应用隐式状态机治理路线（#915）第二专项（#917），将原本依赖读取 `AuditLog` 反推业务状态的 4 个核心模型全面升级为**数据库持久化显式状态列 + 数据库触发器防线 + 显式流转守卫**，彻底消除审计日志耦合、多步临时态绕行与静默状态错判，同时保留全部 `AuditLog` 写入轨迹：

1. **`FundMovement`（资金移动台账）**：新增显式终态 `abandoned` 及撤回/放弃审计列（`lastWithdrawnByUserId/At`、`withdrawReason`、`abandonedByUserId/At`、`abandonReason`）；`withdraw()` 改为单次原子 `submitted -> draft` 更新（移除经由 `review_returned` 的两步绕行，同时数据库触发器向后兼容既有 `submitted -> review_returned -> draft` 路径）；`abandon()` 持久化 `status = 'abandoned'` 并由数据库触发器 `guard_fund_movement_lifecycle()` / `guard_fund_movement_leg_immutable()` / `guard_fund_movement_relationship_immutable()` 强制终态不可变；Web 端 `FundMovementPage.vue` 同步补充 `abandoned: "已放弃"` 标签并保持动作清单行号零漂移。
2. **`CompanyHistoryExpenseBatch`（公司历史日常费用批次）**：新增显式 `status` 列（`draft | under_review | partially_activated | activated | abandoned`）及撤回/放弃审计列；移除 `loadLifecycleStates()` 对 `AuditLog` 的全部运营读查询，建立显式流转矩阵 `COMPANY_HISTORY_EXPENSE_BATCH_TRANSITIONS`；数据库触发器 `CompanyHistoryExpenseBatch_lifecycle_guard` 与 `CompanyHistoryExpenseRow_batch_status_guard` 强制阻断已放弃批次及草稿批次的非法核验与变更。
3. **`PublicCashHandover`（对公现金交接）**：新增显式 `status` 列（`pending | confirmed | awaiting_reconciliation | withdrawn | superseded`）及撤回审计列；修复“无期初预期余额（`expectedBalanceYuan IS NULL`）且实交=实收（`handoverDifferenceYuan === '0.0000'`）却被误判为 `awaiting_reconciliation`”的历史缺陷（在服务层、触发器与回填 SQL 三处一致收敛为 `confirmed`）；通过 `SECURITY DEFINER` 触发器 `jg_cash_handover_sync_on_receipt()` 与 `jg_cash_handover_supersede_on_revision()` 自动维护签收/失效状态，确保 `PublicCashHandoverService.confirm()` 对 `PublicCashHandover` 零直接 `UPDATE`，100% 兼容 Task407 受限角色 `jg_task01_runtime` 零 `UPDATE` 契约；`withdraw()` 在递增 `RegisteredFundAccount.writeRevision` 之前持久化 `status = 'withdrawn'`。
4. **`ProjectCloseDecisionSubmission`（项目结项最终利润与分配确认单）**：新增显式 `status` 列（`submitted | withdrawn | confirmed`）及撤回审计列；保留原 `pol109_immutable_history_guard()` 保护其余 10 张 POL-109 不可变表不动，新增专用 `pol109_decision_submission_lifecycle_guard()`；在 `ProjectCloseProfitConfirmation` 与 `ProjectCloseDistribution` 上安装 `BEFORE INSERT` 触发器 `pol109_guard_confirmation_submission_status()`，在数据库内核层（含原始 SQL `INSERT`）彻底阻断对已撤回/已确认确认单的确认写入（`ERRCODE 23514`），并由 `AFTER INSERT` `SECURITY DEFINER` 触发器自动同步 `status = 'confirmed'`。
5. **跨模块待办与审批进度读链路**：迁移 `services/api/src/me/independent-pending-work-items.ts` 与 `services/api/src/approval/independent-approval-progress.sources.ts` 中涉及上述 4 模型的全部状态查询至显式持久化列，全仓生产源码对这 4 个模型的运营级 `AuditLog` 状态读取清零。

## 5 组线性提交摘要（基于 `origin/main` `cbe91c7eb`）

1. **数据库 Schema、迁移 `#423` 与门禁清单**（`efb8dd58a`，7 files, +1784/-9）
   - `services/api/prisma/schema.prisma`：4 个模型新增显式状态/撤回/放弃列、外键与复合索引。
   - `services/api/prisma/migrations/20261225020000_explicit_status_machines_for_auditlog_backed_models/migration.sql`（SHA256 `3dd66bc63720423138963180fa234552ef7165b79fe9923be15b4344108751e6`）：
     - 单事务 100% 增量无破坏性 DDL、双次重跑幂等、零修改/零删除 `AuditLog`、全部标识符 `<= 63` 字节、零改动历史迁移与已封缄文件（`run-task398-shared-standard-local.cjs`、`prepared/task25/*`、`employee-onboarding-runtime-grants.sql`）。
     - `FundMovement` 回填期间在单事务内临时禁用 `FundMovement_require_write_context` 与 `FundMovement_insert_forces_draft` 以保持历史行精确 `revision`，随后立即重新启用并在 `COMMIT` 前断言两者 `tgenabled = 'O'`。
     - 最小权限 ACL：对全部新增/替换触发器函数执行 `REVOKE ALL ON FUNCTION ... FROM PUBLIC`；仅向非超级用户 `jiangkong_runtime` 授予 `PublicCashHandover` 与 `ProjectCloseDecisionSubmission` 的 4 列窄范围 `UPDATE ("status", "withdrawnAt", "withdrawnByUserId", "withdrawReason")`（绝不授予 `PUBLIC` 或 `jg_task01_runtime`，零 `DELETE`/`TRUNCATE`）并在迁移内自检断言。
   - 同步登记迁移基线与动态门清单：`database-dynamic-gate-manifest.json`（`expectedDirectoryCount: 423`）、`dynamic-gate-353.cjs`、`local-staged-tail-qualification.cjs`（`CANDIDATE423=8344f2026b7b3da733d3cfdb2dec2c9941946a4e73b3daf867eceb08c80df813`）、`run-database-dynamic-gate-local.cjs`、`scripts/lib/pol21-cross-domain-acceptance.mjs`。
2. **`FundMovement` 与 `PublicCashHandover` 显式状态机及 Web 标签适配**（`f36fe1146`，9 files, +805/-233）
   - `fund-movement.domain.ts/.spec.ts`、`fund-movement.service.ts`、`fund-movement-withdraw.service.spec.ts`、`public-cash-handover.service.ts`、`public-cash-handover.service.spec.ts`、`public-cash-handover-withdraw.service.spec.ts`、`apps/web-admin/src/pages/fund-movements/FundMovementPage.vue`、`fund-movement-ledger.test.ts`。
3. **`CompanyHistoryExpenseBatch` 与 `ProjectCloseDecisionSubmission` 显式状态机**（`009187388`，5 files, +983/-335）
   - `company-history-expense.service.ts`、`company-history-expense-withdraw.service.spec.ts`、`project-close-profit.service.ts`、`project-close-profit.service.spec.ts`、`project-close-profit-withdraw.service.spec.ts`。
4. **跨模块待办与审批进度读链路迁移**（`80ec89940`，5 files, +574/-220）
   - `independent-pending-work-items.ts/.spec.ts`、`independent-approval-progress.sources.ts/.spec.ts`、`draft-visibility-regression.spec.ts`。
5. **真实隔离 PostgreSQL 16 集成测试**（`64e1b3a69`，1 file, +1199）
   - `services/api/src/database/issue917-explicit-status-machines.pg.spec.ts`：默认无 PG 环境变量时自动 `skip`，在一次性 `postgres:16` 容器下端到端验证 423 台账与 `CANDIDATE423`、预置历史 `AuditLog` 回填与双次重跑幂等、4 张表数据库级强拦截、受限角色 `jiangkong_runtime` 最小列级 ACL，以及 Task407 `jg_task01_runtime` 零 `UPDATE` 兼容（含 `expectedBalanceYuan IS NULL` -> `confirmed`）。

## 验证命令与实测结果（代码候选 `64e1b3a69`）

| 类别 | 命令 | 结果 | 统计 / 证据 |
| --- | --- | --- | --- |
| 变更分档 | `pnpm verify:verification-tier:local` | PASS（自动计算 `T1`） | 27 文件（触发原因：迁移 `#423`、`schema.prisma` 及资金/现金/历史费用/审批路径） |
| 后端受影响与邻近领域 Jest | `pnpm --filter @jiangkong/api exec jest --runInBand --testPathPattern='src/(fund-movement\|fund-account\|history-expense\|project-close-profit\|me\|approval\|common)/' --testPathIgnorePatterns='\.pg(\.diagnostic)?\.spec\.ts$'` | PASS | **128/128 套件通过（1355/1355 passed，1 套件/10 用例按设计跳过）**，62.15s |
| 新增 PG 套件默认跳过检查 | `pnpm --filter @jiangkong/api exec jest --runInBand src/database/issue917-explicit-status-machines.pg.spec.ts` | PASS | **1 skipped（3/3 skipped，0 failed）**，0.19s |
| API 静态、构建与业务错误检查 | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck && lint && build && check:business-errors` | PASS | 0 errors；英文业务错误扫描 1296 个生产 TS 文件通过 |
| Web 受影响单测与静态/UI/构建 | `pnpm --filter @jiangkong/web-admin exec vitest run src/pages/fund-movements/fund-movement-ledger.test.ts src/api/wave3-nomig-withdraw.api.test.ts` + `typecheck && lint && check:ui && build` | PASS | Vitest **2/2 文件、5/5 passed**；`check:ui` 342 文件 0 违规；`vue-tsc` / `eslint` / `vite build` 0 errors |
| 迁移基线检查 | `pnpm check:migration-baseline` | PASS | `status: "clean"`, `expectedDirectoryCount: 423`, `drift: []`, 终端校验和 `3dd66bc6...` |
| 业务归零工具（Node 22） | `PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH" node --test services/api/scripts/business-zeroing-tool.test.cjs` | PASS | **75/75 passed**（3.53s） |
| CI 编排与动态门测试 | `pnpm test:ci-orchestration` | PASS | **293/293 passed**（16.00s，含迁移基线与动态门测试） |
| 架构边界与业务语言 | `pnpm check:architecture-boundaries && pnpm check:business-language` | PASS | 1926 生产文件，0 新增违规（且顺带消除 1 项历史记录） |
| 全站发布清单 | `pnpm inspect:release-manifests` | PASS | 1167 路由 / 738 动作 / POL-21 15/15 / POL-23 ready / 0 blockers |
| 真实隔离 PG 16（`#917` 专项全链） | 本地一次性 `postgres:16` 容器（`3fa1ee0657ea`）执行 `STAGED_CANDIDATE423_QUALIFICATION` + 迁移至 `#422` 快照预置 4 表历史数据与 `AuditLog` + 迁移 `#423` 双次执行幂等 + `jiangkong_runtime` / `jg_task01_runtime` 角色实测 + `jest --runInBand src/database/issue917-explicit-status-machines.pg.spec.ts` | PASS | **3/3 E2E 通过（0.986s）**：① 423 台账与 `CANDIDATE423` 精确匹配；② 全 4 表历史 `AuditLog` 回填 100% 精确（含 `FundMovement` 保留原 `revision`、`CompanyHistoryExpenseBatch` 同时间戳优先级、`PublicCashHandover` `expectedBalanceYuan=NULL` -> `confirmed`、`AuditLog` 8/8 行零改动、`FundMovement` 触发器 `tgenabled='O'`）且双次重跑完全幂等；③ DB 层拦截已放弃 `FundMovement` 提交/编辑、原始 SQL 确认已撤回 `ProjectCloseDecisionSubmission`（`ProfitConfirmation` 与 `Distribution` 均报 `23514`）、签收已撤回/失效 `PublicCashHandover`、核验草稿/变更已放弃 `CompanyHistoryExpenseBatch`；④ `jiangkong_runtime` 列级窄授权验证通过（越权列 `UPDATE` 与 `DELETE` 报 `42501`），且撤销其 `AuditLog` `SELECT` 后 `list()` 仍精准返回显式状态；⑤ `jg_task01_runtime` 在零 `UPDATE` 权限下通过 `PublicCashHandoverService.start()` + `confirm()` 顺利完成 `expectedBalanceYuan=NULL` -> `confirmed` 与差额 -> `awaiting_reconciliation`；⑥ `docker rm --force --volumes 3fa1ee0657ea` 清理完成，0 残留 |
| 真实隔离 PG 16（已有历史费用回归） | `node services/api/prisma/run-issue417-history-expense-local.cjs` | PASS | `ISSUE417_RECEIPT status: PASSED`（`candidateSha: 64e1b3a69e0074779573ee7c3cf80c8c5576d2dd`, `worktreeClean: true`, 7.60s，一次性容器自动清理 0 残留） |

## 回滚兼容性与未覆盖边界

1. **回滚安全性**：迁移 `#423` 仅执行增量 `ADD COLUMN`、约束/触发器更新与幂等回填，零破坏性 DDL、零改写/删除 `AuditLog`，保留 `FundMovement` `submitted -> review_returned -> draft` 兼容路径与 `PublicCashHandover.withdraw()` 既有响应结构；若发布后需回滚应用代码至 `#917` 前版本，数据库结构与触发器保持前向兼容。
2. **尚未推送与提 PR**：按 `AGENTS.md` 规范，分支停留在本地等待所有者确认后再推送远端、创建 PR（`验证分档: T1`、`Closes #917`、`Part of #915`），并在合并后持续跟踪 `main` 完整 CI（含 `Verify change verification tier`、`Secret Scan` 与全量数据库动态门禁）至全绿。
3. **本地 Docker 基线注记**：本机既有历史停止容器 `7081dc82fff8`（`jgzg-ui-audit-pg16-20261206`，创建于 2 周前）按 `docs/runbooks/local-development-docker-cleanup.md` 未触碰；本次全部新建临时容器及匿名卷均已按精确 ID 强制移除并核验 0 残留。
