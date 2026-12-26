# 跨端共享状态机合同、历史词汇兼容与前端草稿/恢复收敛（Issue #920 T1 验证回执）

- 日期：2026-12-26
- 分支：`feat/issue-920-shared-state-contracts-and-ui-convergence`
- 代码基线：`origin/main` @ `680a38d93`（`680a38d9300592174a0b857a0987447710a61957`）
- 代码候选 SHA：`f7d086b4b`（`f7d086b4bcb9b41522ea989f878c1ad849f77e84`，90 files changed, +4345/-908；本回执文件以独立文档提交追加）
- 验证分档：`T1`（自动计算 `T1`，触及共享领域审批/合同/费用/结算状态合同与跨端后端/前端关键路径；零数据库 Schema 或迁移变更）
- 关联 Issues：Closes #920（Part of #915，全应用隐式状态机治理路线收官里程碑）

## 业务与安全目标

完成全应用隐式状态机治理路线（#915）的最终跨端收敛里程碑（#920），在不引入任何破坏性数据库变更与零兼容风险的前提下，将前后端分散的状态流转判断、历史词汇别名、文案正则推断与浏览器跨标签锁/草稿恢复逻辑统一收敛到唯一真源：

1. **`@jiangkong/shared-domain` 共享状态机转换表、历史词汇兼容与结构化读模型契约**：
   - `project-fund-dispute.ts`、`necessary-expense-reserve.ts`、`clearing.ts`：补齐权威状态列表（含 `abandoned`）与完整 7 动作工作流转换矩阵（`PROJECT_FUND_DISPUTE_TRANSITIONS`、`NECESSARY_EXPENSE_RESERVE_TRANSITIONS`、`CLEARING_EVENT_TRANSITIONS`）及统一求值函数（`evaluate*Transition`、`canTransition*Status`、`canRun*Action`，覆盖 `evidenceLevel === "B"` 见证与发起人撤回/自审隔离规则），同时完整保留既有 4 动作子集导出零破坏。
   - `approval.ts`、`statuses.ts`、`temporary-contract-advance.ts`：统一审批退回上一节点（`return_to_previous` + 历史 `reject_previous` 只读兼容）、结算审批/待归档历史别名（`in_approval`、`archive_pending`）、异步文书生成状态（标准 `succeeded` + 历史 `success` 只读兼容）、付款状态 `abandoned` 及临时合同垫付 `draft` 状态常量与归一化工具。
   - `core-flow-read-model.ts`、`sensitive-action-error.ts`：为 `SettlementDetailReadModel` 增量扩展结构化读模型字段（`status`、`governanceVersion`、`paymentEligibility`、`archiveProgressVisible`、`draftExcelAvailable`、`signatureGenerationState`），并新增结构化敏感操作错误码契约（`SENSITIVE_ACTION_ERROR_CODES`、`isPasswordFieldErrorCode()`）。
2. **后端消费共享状态机、规范化异步文书写入与输出结构化信号（零 DB 迁移）**：
   - `project-fund-dispute/*`、`necessary-expense-reserve/*`、`clearing/clearing.service.ts` 全部接入 `@jiangkong/shared-domain` 权威流转守卫，封堵 `edit`/`withdraw`/`abandon` 状态绕过，完整保留既有 HTTP 状态码与中文报错文案。
   - `contract-document.processor.ts` 统一新写入规范态 `"succeeded"`，全链路 DB 查询与守卫通过 `ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES`（`["succeeded", "success"]`）100% 兼容生产历史 `"success"` 数据，API 读接口经 `normalizeAsyncDocumentJobStatus()` 统一输出规范态 `"succeeded"`。
   - `settlement-read.service.ts` 增量输出结构化结算读模型信号（历史 `archive_pending`/`in_approval` 兼容且不向旧态暴露 `confirm_archive`）；`auth.service.ts` 在密码确认与限流异常中附加结构化 `SENSITIVE_ACTION_ERROR_CODES`（精确保持既有 HTTP 状态码与中文文案）；`approval/*` 接入 `isReturnToPreviousAction()` 与 `RETURN_TO_PREVIOUS_APPROVAL_ACTION_DB_VALUES`。
3. **前端消除文案正则推断与状态合同对齐**：
   - `SettlementDetailPage.vue` & `settlement-detail.config.ts`：移除全部中文文案正则/子串状态推断，全面改由结构化读模型字段与 HTTP 状态驱动；经跨切片审查修复 `isGovernedSettlementSignatureFlow()`（严格采用 `governanceVersion >= 1` 并排除恒定非空的 `signatureGenerationState`，确保旧 V1 `governanceVersion: 0` 结算 100% 保持非治理态）。
   - `SensitiveActionDialog.vue`、`error-message.ts` 及 5 处核心详情页：以结构化 `errorCode`（`isPasswordFieldErrorCode`）替代 `/密码/` 文案正则；`clearing`、`project-fund-dispute`、`necessary-expense-reserve` 前端 `.state.ts` 直接消费 `shared-domain` 权威表；修复 `ExternalContractDetailPage.vue` 漏判 `return_to_previous` 与 `system-governance-readonly.config.ts` `paymentStatusLabels` 补齐 `abandoned`。
4. **前端跨标签互斥锁、版本化本地恢复存储与草稿竞态修复**：
   - 新增 `apps/web-admin/src/lib/web-lock.ts`（`acquireCrossTabLock`：`navigator.locks` + 进程内 FIFO 互斥 + `localStorage` TTL 租约降级）与 `apps/web-admin/src/lib/local-recovery-storage.ts`（安全读写、版本化信封与 `createDebouncedRecoverySaver`）。
   - 收敛 `refresh-lock.ts`、`local-business-form.ts`（移除无 `navigator.locks` 时的硬抛错，保留 CAS `revision` 冲突与墓碑保护）、`registered-payment-pending-attempt.ts`、`spot-payment-local-draft.ts`、`use-contract-signed-archive.ts`（AST 因果证明 100% 不变）、`useServerFormDraft.ts`；在 `SpotProcurementDetailPage.vue` 收敛 800ms 自动保存定时器、修复 `confirmEditProjectSwitch()` 切换项目时先等待定义加载再改写 `editForm.projectId` 的竞态，并接入 `:error-code`；100% 零 `localStorage` 键名与载荷格式破坏。

## 6 组线性提交摘要（基于 `origin/main` `680a38d93`）

1. **`shared-domain` 共享状态机与结构化契约**（`9ce174251`，18 files, +1358/-14）
   - 权威状态机转换表、历史词汇归一化与兼容常量、结算结构化读模型字段、敏感操作错误码与 11 组单测。
2. **后端消费共享状态机、文书规范化与结构化信号**（`7a31c52fd`，33 files, +916/-222）
   - `project-fund-dispute`、`necessary-expense-reserve`、`clearing`、`contract-document`/`contract`/`contract-workbench`/`archive`/`draft-retention`、`settlement`、`auth`、`approval`（零 `prisma/` 改动）。
3. **前端状态合同、结构化错误码与结算详情去正则化**（`ec7f759ac`，21 files, +634/-138）
   - `SettlementDetailPage.vue`、`settlement-detail.config.ts`、`SensitiveActionDialog.vue`、`error-message.ts`、3 个领域 `.state.ts`、`ExternalContractDetailPage.vue`、`ApprovalProgressPanel.vue`、`system-governance-readonly.config.ts` 及 4 处 `:error-code` 接入。
4. **前端跨标签锁、恢复存储与零星采购草稿收敛**（`36144d85c`，13 files, +1362/-459）
   - 新增 `web-lock.ts`、`local-recovery-storage.ts`；收敛 6 个草稿/锁模块与 `SpotProcurementDetailPage.vue` 项目切换竞态修复。
5. **全站清单模块数与行号偏移刷新**（`46f0acd7b`，2 files, +72/-72）
   - `docs/product/manifests/web-api-wrappers.json`（`productionModuleCount` `623 -> 625`，`reachableProductionModuleCount` `601 -> 603`）与 `docs/product/manifests/web-page-actions.json`（仅模块数与 `sourceLine` 偏移，零语义变更）。
6. **集成测试对齐历史文书 HTTP 回读规范态断言**（`f7d086b4b`，3 files, +3/-3）
   - `task10-semantic-queue.http.spec.ts`、`task10-semantic-worker.http.spec.ts`、`task10-table-layout-worker.http.spec.ts` 保留历史库 `status: "success"` 种子行，将 HTTP 接口回读断言对齐至规范态 `"succeeded"`，端到端证明历史库数据读兼容。

## 验证命令与实测结果（代码候选 `f7d086b4b`）

| 类别 | 命令 | 结果 | 统计 / 证据 |
| --- | --- | --- | --- |
| 变更分档 | `pnpm verify:verification-tier:local` | PASS（自动计算 `T1`） | 90 个改动文件（基线 `origin/main` `680a38d93`，零 `services/api/prisma/` 变更） |
| 共享领域全套检查 | `pnpm --filter @jiangkong/shared-domain build && test && typecheck && lint` | PASS | **49/49 测试文件、408/408 passed**；`tsc` / `eslint` 0 errors |
| 后端 14 域 Jest 回归 | `pnpm --filter @jiangkong/api exec jest --runInBand --testPathPattern='src/(project-fund-dispute\|necessary-expense-reserve\|clearing\|contract-document\|contract\|contract-workbench\|contract-template\|archive\|draft-retention\|settlement\|auth\|approval\|temporary-contract-advance\|payment)/'` + 修复 3 个旧 `"success"` HTTP 回读断言后复验 | PASS | **321/321 激活套件通过（4,830/4,830 passed，0 failed；16 个 PG 套件无环境变量时按设计跳过）**；其中 `task10-semantic-queue`/`task10-semantic-worker`/`task10-table-layout-worker` 修复后 **3/3（9/9 passed）** |
| API 静态、构建与业务错误检查 | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck && lint && build && check:business-errors` | PASS | 0 errors；英文业务错误扫描 **1,297 个生产 TS 文件**，精确允许 134 处内部英文哨兵，0 违规 |
| Web 14 目录 Vitest 回归 | `pnpm --filter @jiangkong/web-admin exec vitest run src/lib/ src/auth/ src/api/ src/composables/ src/components/ src/pages/settlements/ src/pages/contracts/ src/pages/payments/ src/pages/clearing/ src/pages/project-fund-disputes/ src/pages/necessary-expense-reserves/ src/pages/spot-procurement/ src/pages/expense-claims/ src/pages/settings/` | PASS | **311/311 测试文件、2,189/2,189 passed（0 failed）**，14.32s |
| Web 静态、UI 规范与生产构建 | `pnpm --filter @jiangkong/web-admin typecheck && lint && check:ui && build` | PASS | `vue-tsc` / `eslint` 0 errors；`check:ui` 扫描 **342 文件，0 项零容忍违规，0 项棘轮超限**；`vite build` 14.45s 通过 |
| 迁移基线检查 | `pnpm check:migration-baseline` | PASS | `status: "clean"`, `expectedDirectoryCount: 424`, `drift: []`（零数据库 Schema/迁移变更） |
| 架构边界与业务语言 | `pnpm check:architecture-boundaries && pnpm check:business-language` | PASS | 扫描 **1,932 个生产源码文件**，0 新增违规（顺带消除 1 项历史记录）；业务语言与制品泄漏检查通过 |
| AST 因果证明与边界单测 | `node --test scripts/inspect-contract-seal-page-action.test.mjs scripts/inspect-generated-archive-page-action.test.mjs scripts/check-architecture-boundaries.test.mjs` | PASS | **19/19 passed（0 failed）**，含印章/生成归档全链路因果证明 |
| CI 编排与动态门测试 | `pnpm test:ci-orchestration` | PASS | **293/293 passed（0 failed）** |
| 全站发布清单（含完整 API 构建） | `pnpm inspect:release-manifests` | PASS（11/11 READY，0 blockers） | `1167` 路由 / `1058` wrappers / `1144` bindings / `738` 动作（业务 722 + 技术 13 + 旧写410 0 + 只读旧入口 15 + 阻塞 0）/ 合同能力矩阵 matched / POL-21 **15/15** / POL-23 ready / 68 合同写路由 / 全站能力矩阵 0 blockers |
| 真实隔离 PG 16 + HTTP（已签结算台账） | `node services/api/prisma/run-issue421-ledger-local.cjs` | PASS | 精确干净候选 `f7d086b4b`（386 张表，PG `16` 一次性容器），**6/6 passed（3.312s，总耗时 14.049s）**，容器与匿名卷自动清理 0 残留 |
| 真实隔离 PG 16 + HTTP（审批中心与 PDF） | `node services/api/prisma/run-issue420-approval-center-local.cjs` | PASS | 精确干净候选 `f7d086b4b`（386 张表，PG `16` 一次性容器），**3/3 passed（4.632s，总耗时 13.912s）**，容器与匿名卷自动清理 0 残留 |

## 回滚兼容性与未覆盖边界

1. **零数据库变更与 100% 向后兼容**：本次改动不触碰 `services/api/prisma/schema.prisma` 与任何迁移文件，迁移基线保持 `#424` 不变；所有旧值（`reject_previous`、`archive_pending`、`in_approval`、`success`）读链路 100% 兼容，所有 `localStorage` 草稿/锁键名与数据结构 100% 保持原样，如需回滚可直接切回 `680a38d93` 零数据风险。
2. **未覆盖边界与后续盯绿**：
   - 本地 PG16 一次性验证采用 `prisma db push` 覆盖已签结算台账（#421）与审批中心（#420）真实数据库与 HTTP 链路；本地 `verify:pol275`/`verify:pol280` 历史分阶段迁移脚本在旧迁移 `20261110020000_contract_direct_archive_intent_source_v1` 处受限于既有分阶段夹具而退出（非本次改动引入，容器已自动清理 0 残留），完整数据库动态门与 GitHub Actions `Verify change verification tier` / `Secret Scan (Gitleaks)` 将在获所有者确认推送提 PR 后由远端 CI 全量补齐。
   - 合并入 `main` 后须按 `AGENTS.md` 持续盯绿至 `main` 全部门禁通过。
3. **尚未推送与提 PR**：按 `AGENTS.md` 规范，分支停留在本地等待所有者确认后再推送远端、创建 PR（`验证分档: T1`、`Closes #920`、`Part of #915`），本次未改动 `PROGRESS.md`。
4. **本地 Docker 基线注记**：本机既有历史停止容器 `7081dc82fff8`（`jgzg-ui-audit-pg16-20261206`，创建于 2 周前）按 `docs/runbooks/local-development-docker-cleanup.md` 未触碰；本次全部新建临时容器及匿名卷均已自动强制移除并核验 0 残留。
