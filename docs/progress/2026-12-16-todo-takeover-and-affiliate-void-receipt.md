# 2026-12-16 待办直达、历史经营接管双专业确认/编辑修复与待确认表外合同事实追加留痕作废（迁移 #403）T1 验证回执

- **日期**：2026-12-16
- **验证分档**：`T1`（自动触发：数据库迁移 `#403`、Prisma Schema、审批/合同路径）
- **目标分支**：`fix/todo-takeover-and-affiliate-void`（基线 `origin/main` @ `7db8e3e7b3b5e844795f7a8dd2d31cf663fb73f2`）
- **整合来源提交**（均经 `verifier` 独立复核）：
  - `takeover-api`（`swarm-takeover-api-ee8e0f2a` @ `c233d9936` → 整合为 `cd9597b87`）
  - `takeover-ui`（`swarm-takeover-ui-ce42cc86` @ `3b85179ff` + `dfaf27c58` → 整合为 `1f6fe9923` + `f928c179a`）
  - `affiliate-void`（`swarm-affiliate-void-a08934c3` @ `42fd1a8e3` → 整合为 `257edb5f7`）
- **数据库迁移基线**：`402` → **`403`**（新增 `20261216163000_affiliate_contract_fact_pending_void`，SHA256 `fe59e5559c038d8c77f51064042e03c52e4413f648fc1609d5329ecf06467ce4`）

## 1. 改动范围摘要（4 项问题收口）

1. **历史经营接管双专业确认与激活快照一致化（后端 + 前端）**：
   - 统一 `operating-takeover.service.ts`（`detail()`、`confirm()`、`activate()`）、`independent-pending-work-items.ts` 与 `independent-approval-progress.sources.ts` 按固定行序 `[{ rowNo: "asc" }, { id: "asc" }]` 计算快照指纹（替代原先易错配的 `c.revision === row.revision`）。
   - `detail()` 新增向后兼容读模型字段：`requiredProfessions`、`confirmedProfessions`（含 `confirmedByName`）、`missingProfessions`、`canActivateNow`、`activateBlockedReason`。
   - 当仍缺专业确认时，待办仅展示给未确认对应专业的主管；全部所需专业确认当前快照后，待办转为「待激活历史经营接管批次」（「双专业已确认，去激活批次」/单专业「专业确认已完成，去激活批次」）。
   - `ProjectOperatingTakeoverPage.vue` 展示各专业确认状态标签、激活前置拦截与 `activateBlockedReason` 提示，并在确认/激活弹窗内联渲染错误提示。
2. **历史经营接管编辑/新建弹窗错误透出与相对方下拉数据源修复**：
   - `operating-takeover.api.ts` 在 400 校验失败时拼接后端 `issues[].message` 明细。
   - `ProjectOperatingTakeoverPage.vue` 为「编辑行」与「新建批次」弹窗补充内联 `<t-alert theme="error">` 错误区（`rowEditError`、`draftDialogError`）及合作单位档案引导提示；打开弹窗时加载启用合作单位（`listBusinessParties`）与参建公司选项（`fetchProjectParticipatingCompanyOptions`）并通过 `:options-by-field` 传入 `<BusinessEntryForm>`，历史导入但未建档的值保留展示为 `xxx（未在合作单位档案中）`。
3. **首页待办与审批进度深链直达**：
   - `operating_takeover_batch` 深链携带 `/历史经营接管?projectId=<projectId>&batchId=<batchId>`，页面自动选中项目与目标批次并打开详情。
   - `project_affiliate_contract_fact`、`project_affiliate_settlement_fact`、`project_affiliate_payment_fact`（含冲正）、`project_affiliate_company_contract` 深链携带 `/项目经营?projectId=<projectId>&tab=affiliate-business`，`ProjectOperatingOverviewPage.vue` 自动切到目标项目与表外业务页签并同步 `visitedTabs`。
4. **待确认表外合同事实追加留痕作废撤回（迁移 `#403` + 后端 + 前端）**：
   - **数据库不变式**：新增 `voidedAt`、`voidedByUserId`、`voidReason` 列及索引 `ProjectAffiliateContractFact_projectId_status_voidedAt_idx`；重建 `ProjectAffiliateContractFact_business_check` 与 `guard_project_affiliate_contract_fact_update()`（`SET search_path = pg_catalog, public, pg_temp`）：
     - 永久禁止 `DELETE`；
     - `confirmed` 记录永久只追加不可改；
     - `voided` 记录为终态且完全不可变；
     - 仅允许 `pending_confirm -> voided`，且强制非空 `voidedAt`/`voidedByUserId`/`voidReason`、确认列全空且 `selfConfirmed = false`、全部业务及身份字段零变更；
     - 部分唯一索引 `ProjectAffiliateContractFact_externalReference_original_key` 与 `ProjectAffiliateContractFact_single_reversal_idx` 排除 `status <> 'voided'`，允许作废误录后重新录入同编号合同事实。
   - **服务端防线**：`POST /projects/:projectId/affiliate-contract-facts/:factId/void`（`@ServiceScopedAuth`）仅允许 `pending_confirm` 状态、禁止 `super_admin`（即便兼任角色或为录入人）、仅允许原录入人或项目 `contract_director`，校验登录密码与必填作废原因，在事务内加锁项目与事实行执行原子 `updateMany`，写入 `AuditLog`（`action: "project.affiliate_contract_fact.void"`）；对已作废记录拒绝确认与补证。
   - **前端交互**：`AffiliateBusinessLedgerPanel.vue` 对已作废记录展示 `已作废` 标签，对可作废待确认记录提供「作废撤回」入口并经 `<SensitiveActionDialog>` 二次确认（密码 + 作废原因 + 能力前置校验）。

## 2. 真实隔离 PostgreSQL 16 验证证据（`affiliate-void` + `verifier` 复核）

- **环境**：本地一次性 `postgres:16` 容器（`--pull=never`，`127.0.0.1` 仅本机回环；验证结束后已 `docker rm --force --volumes` 彻底清理，`docker ps -a` 确认 0 残留）。
- **迁移实测**：按序完整应用前置迁移、`20261209180000`、`20261209181000` 及 `#403` `20261216163000_affiliate_contract_fact_pending_void`：PASS。
- **数据库所有者实测（`RUN_PROJECT_AFFILIATE_BUSINESS_DB_TESTS=1`）**：`project-affiliate-business-fact-db.spec.ts` **4/4 PASS**（覆盖 `pending_confirm -> voided`、空原因拒绝、业务字段篡改拒绝、`voided` 终态不可变、`DELETE` 拒绝、作废后同 `externalContractReference` 重新录入成功）。
- **受限非超管角色实测（`jiangkong_runtime`，仅 `SELECT, INSERT, UPDATE`，无 `DELETE`）**：确认、作废、重录全部 PASS，`DELETE` 在 PG 权限层（`42501 permission denied`）与触发器层双重阻断。

## 3. 整合分支全量合并验证结果

在整合分支 `fix/todo-takeover-and-affiliate-void` 上完成清单刷新后实跑：

| 检查项 | 结果 | 详情 |
| --- | --- | --- |
| API 针对性 Jest 回归（8 套件） | PASS | `228 / 228` 用例通过（含 `operating-takeover.service`、`independent-pending-work-items`、`independent-approval-progress.sources`、`me.service`、`independent-approval-progress.service`、`project-affiliate-business.service`、`affiliate-contract-fact-void-migration-403`、`project-affiliate-business-fact-schema`） |
| API `typecheck` & `lint` | PASS | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck` 与 `lint` 0 错误 |
| Web Admin 针对性 Vitest 回归（7 文件） | PASS | `195 / 195` 用例通过（含 `operating-takeover.api`、`project-operating-takeover-review-flow`、`project-operating-overview-tab-deeplink`、`core-flow-read.api`、`affiliate-business-ledger.structure`、`AffiliateBusinessLedgerPanel.void`、`project-stage-d-capability-gates.structure`） |
| Web Admin `typecheck` / `lint` / `check:ui` | PASS | 全站 309 个模板/样式文件 0 零容忍违规、0 棘轮超限 |
| 数据库迁移基线校验 | PASS | `pnpm check:migration-baseline`：`expectedDirectoryCount: 403`，`drift: []` |
| 全站 10 份发布清单核验 | PASS | `pnpm inspect:release-manifests --skip-build`：980 路由、877 封装/962 绑定、551 页面动作、POL-21 15/15 主线、POL-23、能力矩阵全部 `ready`，0 阻塞、0 差异 |
| CI 编排与架构边界门禁 | PASS | `pnpm test:ci-orchestration`：`293 / 293` 通过（含 `architecture-boundaries` 0 退化） |
| 变更分档校验 | PASS | `pnpm verify:verification-tier:local`：自动计算 `T1` |

## 4. 未覆盖边界与后续步骤

- 本回执覆盖合并前整合分支与本地真实 PG 16 验证；GitHub PR CI 门禁与合并后 `main` 全量 CI 将在 PR 阶段自动跑完。
- 生产环境尚未发布，待所有者明确确认合并 PR 及正式发布后再更新 `PROGRESS.md` 并补录生产实机上线回执。
- 顺带记录（范围外、非阻塞）：`services/api/src/contract-ledger/contract-classification-preflight.service.ts:105` 查询 `{ projectId, counterpartyVersionId: null }` 暂未过滤 `status`，后续可单开清理任务处理。
