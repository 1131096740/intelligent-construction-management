# 合同审后三步（盖章 / 上传双签件 / 归档确认）全链路协同与体验改造（T1 主回执）

- **日期**：2026-12-29
- **分支**：`feat/contract-post-approval-flow`（基线 `origin/main` = `c02e24866`）
- **实测候选 SHA**：`921956237955ef390fe3bd3ed04febc2976f1393`（本回执提交紧随该候选 SHA，无代码改动）
- **自动计算分档**：`T1`（`pnpm verify:verification-tier:local` 触发数据库迁移 `#425` 及 `approval`/`contract`/`me`/`file` 权限与状态核心路径）
- **数据库迁移**：**新增 1 个迁移（`#425`）** `services/api/prisma/migrations/20261229020000_contract_v2_archive_images_and_staff_scope/migration.sql`（SHA-256：`f09048346d3efb0e836a0ff75aedd184c86dff6a89384b4839516a6420041387`），同步推进 3 层上行闭环锁与迁移基线（425 迁移，0 漂移）
- **生产触碰**：**0 次**（未触碰 `jgzg-prod`、生产库或腾讯云 COS）

## 一、核心改动与根治清单

### 1. 数据库迁移 `#425` 与现网 P0 地雷拆弹（`services/api/prisma/migrations/20261229020000_contract_v2_archive_images_and_staff_scope/migration.sql`）
- **拆 PR `#900` 现网地雷**：修复 `public.jg_assert_contract_archive_v2_manifest(p_archive_id TEXT)`，将 `counterpartySignedFiles` 数组长度约束从 `NOT BETWEEN 1 AND 20` 修正为 `NOT BETWEEN 0 AND 20`，避免新签合同走免审前乙方扫描件流程时在最终归档落库阶段被触发器拒绝。
- **表内 V2 双签原件支持图片（PDF / JPG / PNG / WEBP）**：放宽 `ContractArchiveEvidenceFile.mimeType` CHECK 约束与 `jg_contract_archive_v2_parent_guard()`，并在真实本地 PG16 上实算 `prosrc` SHA-256 级联更新 3 层闭环锁（`jg_require_contract_direct_upward_source_v2` → `jg_upward_archive_catalog_projection_v2` → `jg_upward_direct_archive_admission_v1`）。
- **已签补充协议补查公司级合同员**：更新 `public.jg_submit_contract_signed_change_v1(...)`，在既有项目成员校验基础上补查 `UserPosition(projectId IS NULL OR projectId = project_id, 'contract_staff')`，保持 `SECURITY DEFINER`、`REVOKE ALL FROM PUBLIC`、`GRANT EXECUTE TO jiangkong_runtime` 与拒 `super_admin` 铁律。

### 2. 表内 V2 协同上传、SoD 双控与状态投影修复（`services/api/src/contract/`、`file/`、`me/`）
- **严格区分 `canUpload` 与 `canCollaborateUpload`**（`contract-final-archive-access.ts`）：保留既有 `canUpload`（仅冻结经办人）守住 V1 合同最终版上传（`contract-seal.service.ts`、`permission.guard.ts`）与履约登记提交隔离（`contract-work-completion-approval.service.ts`）；新增 `canCollaborateUpload` 支持本项目有效项目级/公司级 `contract_staff` 与全局 `contract_director` 协同上传表内 V2 双签原件；**仅原冻结经办人且为现役全局 `contract_director` 保留 `canSelfConfirm`**，非经办主管协同上传严禁自审（强制另一全局主管确认）。
- **V2 双签原件支持 1–20 份 PDF/JPG/PNG/WEBP 与原样归档**：`file.service.ts` 放开 `.webp` 并修正通用上传人报错文案；`contract-v2-archive.service.ts` 拆分真实上传人（`fileUploaderUserId`）与 DB 经办归属（`authorityOwnerUserId`）并双记录审计日志；变更补充协议并入原合同时自动用 `pdf-lib` 封装有序图片为多页 PDF 副本供 `jg_submit_contract_signed_change_v1` 使用；旧生成式表外/对上 `ContractVersion` 保持提审与确认均为 PDF-only 一致校验。
- **已签补充协议图片直传封装与内联预览**：`contract-signed-change.service.ts` 接入 `prepareOwnedSignedChangeAppendix`（图片自动封装 PDF、事务失败清理孤儿副本）并在 `list()` 返回 `appendixFileName`/`appendixMimeType`，消除内联预览空白。
- **消除同屏状态打架**：`contract-read.service.ts` 在 `v2Lifecycle.state === "pending_archive_confirm"` 时将详情顶栏与版本列表投影为 `pending_archive_confirm`（「待归档确认 / 合同部主管」）。

### 3. 统一底部三步进度条、待办分流（方案 A）与零模板新增短信补齐（`services/api/src/approval/`、`me/`、`project/`、`packages/shared-domain/`）
- **新增 3 节点进度源与催办**：`independent-approval-progress.sources.ts` 新增 `contract_post_approval`（表内 V2）与 `external_contract_post_approval`（表外/对上，表外自动标「施工企业盖章（免我方用章）」已通过），接入手动催办与第 2 节点（待上传双签件）超期自动催办（映射 `seal_archive` 模板），保留旧 `contract_seal`/`contract_archive` 兼容且不重复入审批中心合并列表。
- **待办队列与分组路由**：`me.service.ts` 放开 `contractV2LifecycleWorkItems` 给本项目有效项目级/公司级合同员（非经办主管自上传不生成幽灵待审红点）；`work-item-action-group.ts` 修复 `supplement` 分组不再硬编码跳转 `/历史合同接管`。
- **完整补齐审后与补录短信**：复用既有 `seal_archive` 汇总待办与 `contract` 即时退回模板（零新增模板），覆盖表内 V2 盖章后通知全部有效合同员、提交归档通知合同主管、主管退回即时短信，以及表外/对上终审通过/盖章完成/上传提交与已签合同补录提交/退回短信。

### 4. Web Admin 全站体验与三步流转一致性（`apps/web-admin/`）
- **合同详情与表外/对上详情**：顶部吸顶主 CTA 直达弹窗（确认盖章 / 上传双签件 / 确认归档），V2 签章区移入「凭证资料」页签并用 `v-show` 常驻保活，底部统一挂载 3 步 `ApprovalProgressPanel`（并与旧面板互斥），无权查看者展示明确下一步指引，全链支持 PDF/JPG/PNG/WEBP 与页序调整及 Windows/WPS 空 MIME 兜底。
- **合同工作台、已签补录与已签补充协议**：工作台接入表内待盖章/待传双签件/待归档确认快捷筛与行动作按钮；已签补录页统一吸顶头部、进度定位与图片支持；`SignedContractChanges.vue` 支持图片上传与深链自动定位待复核记录。
- **首页、移动端与顶栏消息铃铛（方案 A）**：首页行动分组卡片、`待上传双签件` 标签、手机底栏角标与顶栏铃铛角标/分组跳转与后端 `actionGroup` 及导航映射 100% 对齐，收紧 `scripts/ui-rules-baseline.json` 2 项样式行数棘轮。

## 二、验证命令与实测结果（候选 SHA `921956237955ef390fe3bd3ed04febc2976f1393`）

| 门禁类别 | 执行命令 | 实测结果 |
| --- | --- | --- |
| 分档判定 | `pnpm verify:verification-tier:local` | 自动判定 **T1**（含迁移 `#425` 与合同/审批/待办/文件核心路径） |
| 真实隔离 PG16 迁移 `#425` 实测 | 一次性隔离 `postgres:16` 容器全量重放 425 迁移 + `contract-v2-archive-migration-425.pg.spec.ts` + `runtime-role-function-contract.cjs` + `docker rm -fv` 零残留核验 | **ALL_PG16_MIGRATION_425_CHECKS_PASSED**（`3/3` PG 用例通过，`jiangkong_runtime` 授权合约通过，3 层 SHA-256 闭环锁通过，容器与匿名卷 0 残留） |
| 后端 9 域全量非 PG 单测 | `pnpm --filter @jiangkong/api exec jest --runInBand --testPathPattern='src/(contract\|contract-workbench\|contract-html-document\|approval\|me\|file\|external-contract-application\|project\|auth)/.*\.spec\.ts$' --testPathIgnorePatterns='(\.pg\.spec\.ts$\|\.native\.spec\.ts$)'` | **226/226 套件通过（4 skipped），3,833/3,833 用例通过（15 skipped），0 失败** |
| 共享域类型检查与单测 | `pnpm --filter @jiangkong/shared-domain typecheck && pnpm --filter @jiangkong/shared-domain test` | **0 错，39/39 文件 374/374 用例通过** |
| 后端类型检查、Lint 与错误规范 | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint && pnpm --filter @jiangkong/api check:business-errors` | **0 错 0 告警（1,095 生产 TS 文件错误规范通过）** |
| 前端类型检查、Lint、UI 严门禁、构建与单测 | `pnpm --filter @jiangkong/web-admin typecheck && lint && check:ui && build` + 联合 Vitest（含 `src/app/`、`src/pages/home/`、`src/pages/contracts/`、`file-upload-policy`、项目组件与 `check-ui-rules.test.ts --strict-baseline`） | **0 错 0 违规（316 文件 0 棘轮超限）、生产构建成功（21.00s）、82/82 测试文件 656/656 用例通过**（独立复核于 `e73f71f37` 全过，`e73f71f37..921956237` 仅改动后端 12 文件） |
| 仓库级迁移基线、边界与业务语言门禁 | `pnpm check:migration-baseline && pnpm check:architecture-boundaries && pnpm check:business-language && pnpm test:ci-orchestration` | **425 迁移 0 漂移、1,659 源码文件 0 新增违规、中文业务语言通过、CI 编排测试 267/267 通过** |

## 三、未覆盖边界与后续步骤

1. **PR 全量远端 CI**：本次已获业务负责人确认推送分支并创建 PR，需以 GitHub Actions 全量 CI（含远端 PostgreSQL 16 迁移与受限角色门禁、全分片后端单测、全量前端单测与 E2E）绿灯为准；**严禁未经二次确认合入 `main`**。
2. **生产发布与迁移执行**：未触碰 `jgzg-prod` 与生产数据库；正式上线前需业务负责人本地预览验收确认并审批生产发布窗口，上线时执行迁移 `#425` 并按规程更新 `PROGRESS.md`。
