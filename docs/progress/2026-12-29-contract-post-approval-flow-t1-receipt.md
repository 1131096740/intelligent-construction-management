# 合同审后三步（盖章 / 上传双签件 / 归档确认）全链路协同与体验改造（T1 主回执）

- **日期**：2026-12-29
- **分支**：`feat/contract-post-approval-flow`（最新同步 `origin/main` = `b37ffa960` / PR `#1009`，PR `#1007`）
- **实测候选 SHA**：`996970300d94c6dda43f41192d4b22e94fd3fa91`（本回执提交紧随该候选 SHA，无代码改动）
- **自动计算分档**：`T1`（`pnpm verify:verification-tier:local` 触发数据库迁移 `#426` 及 `approval`/`contract`/`me`/`file` 权限与状态核心路径）
- **数据库迁移**：**新增 1 个迁移（同步 PR `#1009` 后为 `#426`）** `services/api/prisma/migrations/20261229020000_contract_v2_archive_images_and_staff_scope/migration.sql`（SHA-256：`f09048346d3efb0e836a0ff75aedd184c86dff6a89384b4839516a6420041387`），同步推进 3 层上行闭环锁与迁移基线（426 迁移，0 漂移）
- **生产触碰**：**0 次**（未触碰 `jgzg-prod`、生产库或腾讯云 COS）

## 一、核心改动与根治清单

### 1. 数据库迁移 `#425` 与现网 P0 地雷拆弹（`services/api/prisma/migrations/20261229020000_contract_v2_archive_images_and_staff_scope/migration.sql`）
- **拆 PR `#900` 现网地雷**：修复 `public.jg_assert_contract_archive_v2_manifest(p_archive_id TEXT)`，将 `counterpartySignedFiles` 数组长度约束从 `NOT BETWEEN 1 AND 20` 修正为 `NOT BETWEEN 0 AND 20`，避免新签合同走免审前乙方扫描件流程时在最终归档落库阶段被触发器拒绝。
- **表内 V2 双签原件支持图片（PDF / JPG / PNG / WEBP）**：放宽 `ContractArchiveEvidenceFile.mimeType` CHECK 约束与 `jg_contract_archive_v2_parent_guard()`，并在真实本地 PG16 上实算 `prosrc` SHA-256 级联更新 3 层闭环锁（`jg_require_contract_direct_upward_source_v2` → `jg_upward_archive_catalog_projection_v2` → `jg_upward_direct_archive_admission_v1`）。
- **已签补充协议补查公司级合同员**：更新 `public.jg_submit_contract_signed_change_v1(...)`，在既有项目成员校验基础上补查 `UserPosition(projectId IS NULL OR projectId = project_id, 'contract_staff')`，保持 `SECURITY DEFINER`、`REVOKE ALL FROM PUBLIC`、`GRANT EXECUTE TO jiangkong_runtime` 与拒 `super_admin` 铁律。

### 2. 表内 V2 协同上传、SoD 双控与状态投影修复（`services/api/src/contract/`、`file/`、`me/`）
- **严格区分 `canUpload` 与 `canCollaborateUpload`**（`contract-final-archive-access.ts`）：保留既有 `canUpload`（仅冻结经办人 + `ProjectMember(contract_staff)` / 全局 `contract_director`）守住 Task 12 / V1 合同最终版上传与履约登记隔离；新增 `canCollaborateUpload` 支持本项目有效项目级/公司级 `contract_staff` 与全局 `contract_director` 协同上传表内 V2 双签原件及已签补充协议；**仅原冻结经办人且为现役全局 `contract_director` 保留 `canSelfConfirm`**，非经办主管协同上传严禁自审（强制另一全局主管确认）。
- **V2 双签原件支持 1–20 份 PDF/JPG/PNG/WEBP 与原样归档**：`file.service.ts` 放开 `.webp` 并修正通用上传人报错文案；`contract-v2-archive.service.ts` 拆分真实上传人（`fileUploaderUserId`）与 DB 经办归属（`authorityOwnerUserId`）并双记录审计日志，文件缺失读取增加 `try/catch` 友好错误；变更补充协议并入原合同时自动用 `pdf-lib` 封装有序图片为多页 PDF 副本供 `jg_submit_contract_signed_change_v1` 使用；旧生成式表外/对上 `ContractVersion` 保持提审与确认均为 PDF-only 一致校验。
- **已签补充协议图片直传封装与内联预览**：`contract-signed-change.service.ts` 将 `prepareOwnedSignedChangeAppendix` 移出 `withSerializableRetry`（前置权限/归属校验、跨 `40001` 重试复用单份 PDF 副本、异常或未消费必清孤儿副本），并在 `list()` 返回 `appendixFileName`/`appendixMimeType`；`project-owner-contract.service.ts` 批量补齐 `fileName`/`fileMimeType`（`summaryOnly` 严守 `null`），消除业主主合同与补充协议内联预览空白。
- **消除同屏状态打架**：`contract-read.service.ts` 在 `v2Lifecycle.state === "pending_archive_confirm"` 时将详情顶栏与版本列表投影为 `pending_archive_confirm`（「待归档确认 / 合同部主管」），待传状态处理人标注「项目/公司合同员」。

### 3. 审前 + 审后「二合一完整流程图」、后端进度源与严格查虫修复（`services/api/src/approval/`、`me/`、`project/`、`packages/shared-domain/`）
- **二合一完整流程图后端数据与可读边界**：
  - `independent-approval-progress.sources.ts` 新增 `contract_post_approval`（表内 V2）与 `external_contract_post_approval`（表外/对上，表外自动标「施工企业盖章（免我方用章）」已通过），接入手动催办与第 2 节点（待上传双签件）超期自动催办（映射 `seal_archive` 模板），保留旧 `contract_seal`/`contract_archive` 兼容且不重复入审批中心合并列表。
  - 修复 V2 已归档读源（`isV1Governed = row.contractGovernanceVersion === 1 && !isV2`）、补齐主管自上传自确认时间线并消除双归档事件重复签名；在 `IndependentReviewNode` / `history` 引入 `nodeIndex` + `historyActions` 精确隔离节点签名，彻底消除重叠角色跨节点串签。
  - 催办闭环补齐：`contractPostApproval.handlers` 纳入 `pendingV2Review.submittedByUserId`（协作合同员可催办主管）；`independent-approval-progress.service.ts` 新增下游 `hasDownstreamRemindEligibility`（合同主管可在待上传阶段催办合同员，且自动排除自己）；`DutyManualRemindMatch` 补充 `alternateIndependentIds` 同步匹配 `contract_post_approval` 与旧 ID。
  - 跨阶段单图可见性：`approval-progress.service.ts` 增加 `canViewContractPostApprovalActor`，确保综合部主管、合同员与合同主管在审后阶段通过 `view=viewable` 读取已通过主审批流，渲染完整「审前审批 → 盖章 → 上传双签件 → 归档确认」单图。
- **待办队列、分组路由与零模板新增短信补齐**：
  - `me.service.ts` 放开 `contractV2LifecycleWorkItems` 给本项目有效项目级/公司级合同员，修复 `deriveSummaryFromTitle` 括号内冒号截断问题；`work-item-action-group.ts` 修复 `supplement` 分组不再硬编码跳转 `/历史合同接管`。
  - 修复 `independent-rejection-notification.service.ts` 排除 `super_admin` 角色过滤键（`key`）；复用既有 `seal_archive` 汇总待办与 `contract` 即时退回模板（零新增模板），覆盖表内 V2、表外/对上与已签合同补录全链路短信通知。

### 4. Web Admin 完整二合一流程图、全站体验与严格查虫修复（`apps/web-admin/`）
- **审批流 + 审后三步二合一完整流程图**（`ApprovalProgressPanel.vue`、`ContractDetailPage.vue`、`ExternalContractDetailPage.vue`）：支持将主审批节点与审后 3 步（盖章 / 上传双签件 / 归档确认）合并呈现为一张完整流程节点图（含「审后归档」阶段分界标、节点内各自独立 `催办`、表外「免我方用章」已跳过展示与移动端单列自适应）。
- **主流程交互、预览与模态框查虫修复**：
  - `OwnerContractPanel.vue` 消费后端 `fileName`/`fileMimeType` 并对未知元数据兜底触发 `loadPreviewBlob` 按真实 MIME 切换 PDF/图片渲染；`JgInlineFileGallery.vue` 预览区与文件能力对齐。
  - `ContractSignedArchiveSection.vue` 保持原生 `<t-dialog @confirm="submitArchive">` 满足全站页面动作证明契约，与 `ContractSignedArchiveDualReviewSection.vue`、`use-contract-signed-archive.ts`、`file-upload-policy.config.ts` 同步支持 PDF/JPG/PNG/WEBP、页序调整及 Windows/WPS 空 MIME 兜底。
  - `SignedContractRecordPage.vue` 与 `AffiliateBusinessLedgerPanel.vue` / `AffiliateCompanyContractPanel.vue` / `OwnerContractPanel.vue` 同步顶部主操作按钮禁用原因与项目能力回传（`AffiliateCompanyContractPanel.vue` 保持 `affiliateCompanyContractRootActions` 单源 AST 证明 0 阻塞）。
  - `ContractWorkbenchClassificationHub.vue` / `ContractListPage.vue`、`home.config.ts`、`WorkItemNotifications.vue` 修复首页超期上传筛选、工作台分类解耦、金额展示与移动端铃铛角标，并收紧 `scripts/ui-rules-baseline.json`（原始货币拼接 12 → 8）。
  - **全站页面级顶部/页签吸顶清理（0 残留、零误伤框架与底部操作栏）**：彻底移除 `JgDetailHeader.vue` `<Teleport to="body">` 悬浮吸顶条与全站 19 张详情页的 `collapsible` 属性，并取消 `JgDetailTabs.vue`、`ContractTakeoverPage.vue`、`SignedContractRecordPage.vue`、`ContractWorkbenchPage.vue` 顶部/Tab 吸顶；严格保留全局框架 `AdminLayout`、连续审批条、移动端底部审批条、表单底栏、弹窗遮罩与表格吸顶表头。
  - **全站 12 张详情页顶栏审批单 PDF 去重（统一收口至底部 `ApprovalProgressPanel`）**：清理 12 张详情页页头重复 `<ApprovalDocumentDownload>` 与旧兜底按钮/死代码（`ContractDetailPage`、`ExternalContractDetailPage`、`SettlementDetailPage`、`PaymentDetailPage`、`PaymentPlanDetailPage`、`ExpenseClaimDetailPage`、`TemporaryContractAdvanceDetailPage`、`OutboundLoanDetailPage`、`OutboundLoanWriteOffDetailPage`、`SpotProcurementDetailPage`、`SpotProcurementPaymentDetailPage`、`GeneralProcurementDetailPage`）；`ApprovalProgressPanel.vue` 增强 `hideDocumentDownload`（作废隐藏）、`documentBusinessId`（透传旧 V1 合同 `contract_seal` 的 `sealTask.id`）、`PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE`（`project_fund_plan`）实例 ID 锁定与 `documentRefreshNonce` 刷新重检；严格保留 4 处非详情/无底部进度条入口（`CompanyTransferPage`、`PersonnelDetailsDrawer`/`EmployeeApplicationsCard`、`ContractEconomicReviewPanel`、`SpotProcurementPaymentDetailPage` 出纳实付态）与 `PaymentDetailPage` 父资金计划 PDF 下载（`downloadParentPlanApprovalPdfWithCapability`）。
  - 同步更新 `scripts/lib/external-owner-contract-page-action-proof.mjs`、`scripts/lib/pol21-cross-domain-acceptance.mjs`、`services/api/prisma/{database-dynamic-gate-manifest.json,dynamic-gate-353.cjs,run-database-dynamic-gate-local.cjs,local-staged-tail-qualification.cjs}`、`docs/product/manifests/retired-web-api-wrappers.json`、`route-usage.registry.json`、`web-page-actions.registry.json`、`web-api-wrappers.json` 与 `web-page-actions.json`（597 actions，0 blockers；同步 `origin/main` `b37ffa960` 后零漂移）。

## 二、验证命令与实测结果（最终候选 SHA `996970300d94c6dda43f41192d4b22e94fd3fa91`）

| 门禁类别 | 执行命令 | 实测结果 |
| --- | --- | --- |
| 分档判定 | `pnpm verify:verification-tier:local` | 自动判定 **T1**（含迁移 `#426` 与合同/审批/待办/文件核心路径） |
| 真实隔离 PG16 迁移与真库联调 | ① 一次性隔离 `postgres:16` 容器全量重放迁移 + `contract-v2-archive-migration-425.pg.spec.ts` + `runtime-role-function-contract.cjs`；② 重建真 PG16 预览库 `jiangkong-once-preview-pg16`（含 `prepared/task16` 与 `20261118185000` 全部 103 项文件绑定真表 + 8 演示账号真实手写签名快照）实测全场景 HTTP | **ALL_PG16_MIGRATION_425_CHECKS_PASSED**（3/3 PG 用例通过，3 层 SHA-256 闭环锁通过）；真 PG16 联调 **`download-ticket-capability` 9/9 HTTP 200（0 个 503）**、`HT-DEMO-001..004` + `BW-DEMO-001` **`/approval-forms/.../capability` 5/5 返回 `200 {"available":true}` 且 `POST .../download` 5/5 生成 130–138 KB 有效审批单 PDF**、`HT-DEMO-002/003` 合同正文 PDF `200` 可预览 |
| 共享域类型检查与全量单测 | `pnpm --filter @jiangkong/shared-domain typecheck && pnpm --filter @jiangkong/shared-domain test` | **0 错，39/39 文件 374/374 用例通过** |
| 后端类型检查、Lint、构建、错误规范与回归单测 | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint && pnpm --filter @jiangkong/api build && pnpm --filter @jiangkong/api check:business-errors` + 合流后核心 3 套件（`me.service.spec.ts` + `contract-v2-archive-dual-control.spec.ts` + `independent-approval-progress.sources.spec.ts` 138/138）+ 9 域 226 套件全量非 PG 单测 | **0 错 0 告警，1,092 生产 TS 文件错误规范通过，核心回归 138/138 通过，生产构建成功** |
| 前端全量类型检查、E2E 类型检查、Lint、UI 严门禁、全量单测与生产构建 | `pnpm --filter @jiangkong/web-admin typecheck && typecheck:e2e && lint && check:ui && node apps/web-admin/scripts/check-ui-rules.mjs --strict-baseline && vitest run --maxWorkers=6 && build` | **0 错 0 违规（318 文件 0 棘轮超限，页面私有 CSS 降至 10,679 行）、494/494 测试文件 3,349/3,349 用例全过（含 `HomePage` 同步后复跑 47/47）、生产构建成功（21.56s）** |
| 全站发布清单、能力矩阵与 CI 编排测试 | `pnpm inspect:release-manifests --skip-build && pnpm test:ci-orchestration` | **889 路由（0 unclassified）、771 API 包装（834 绑定）、597 页面动作 0 blockers、用户可填写入口清单 582 业务动作 / 0 blockers、POL-21 15/15、POL-23 ready、全站能力矩阵 0 blockers、CI 编排测试 268/268 通过（含 `426` 动态门禁准入）** |
| 仓库级迁移基线、边界与业务语言门禁 | `pnpm check:migration-baseline && pnpm check:architecture-boundaries && pnpm check:business-language` | **426 迁移 0 漂移、1,657 源码文件 0 新增违规、中文业务语言通过** |

## 三、未覆盖边界与后续步骤

1. **PR `#1007` 全量远端 CI**：本次已获业务负责人确认更新分支 `feat/contract-post-approval-flow` 触发 PR `#1007` 远端全量 CI（含远端 PostgreSQL 16 迁移与受限角色门禁、全分片后端单测、全量前端单测与 E2E），需全部门禁绿灯；**严禁未经二次确认合入 `main`**。
2. **本地真库预览环境清理**：业务负责人本地验收通过后，已优雅停止本地预览 API（`127.0.0.1:3100`）与 Vite（`localhost:5173`），并按 `docs/runbooks/local-development-docker-cleanup.md` 精确移除一次性容器 `jiangkong-once-preview-pg16`（`4d7db5b91a44...`）及其匿名卷（`b9510ff08b73...`），核验 0 残留。
3. **生产发布与迁移执行**：未触碰 `jgzg-prod` 与生产数据库；正式上线前需业务负责人本地预览验收确认并审批生产发布窗口，上线时执行迁移 `#425` 并按规程更新 `PROGRESS.md`。
