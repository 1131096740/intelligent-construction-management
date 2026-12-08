# 2026-12-08 费用报销附件自动上传全屏直显与系统管理员审批提示 T1 验证回执

- 日期：2026-12-08
- 分支：`fix/expense-attachments-inline-and-super-admin-ux`
- 代码候选 SHA：`8c0a80a620540f28c01f4a10261bf05b80dc4cfc`（本回执为纯文档追加提交，相对该 SHA 无源码、Schema、迁移或清单变更）
- 验证分档：`验证分档: T1`（由 `pnpm verify:verification-tier:local` 自动计算，触发项含 `permission.guard.ts` 与 `expense-claim.service.ts`）
- 外部影响：零生产操作、零生产库写入、零外部服务调用；无数据库 Schema 或迁移变更。

---

## 1. 本次改动范围

1. **选完文件自动上传并绑定，消除「时钟图标」误导与漏传风险**：
   - 新增 `apps/web-admin/src/pages/expense-claims/components/ExpenseClaimAttachmentUploader.vue`，采用 `<t-upload theme="custom" :model-value="[]" :auto-upload="false" multiple>`，选完文件后立即自动上传并绑定，不再展示 TDesign 默认等待队列时钟图标，也不再需要二次点击「上传并绑定附件」。
   - 上传中或存在未重试/未清除的失败附件时，前端拦截「提交审批」，并给出重试与清除操作。
2. **草稿页、详情主屏与「办理费用审批」页直接铺开展示全部图片与 PDF 附件 + 全屏查看**：
   - 新增 `apps/web-admin/src/pages/expense-claims/components/ExpenseClaimAttachmentGallery.vue`，自动通过受控短时票据（`downloadPrivateFileByTicket(..., "preview-blob")`）拉取图片与 PDF，图片直接整宽展示，PDF 通过 `LayoutPdfPreview`（PDF.js Canvas）直接逐页展示，手机与电脑均可直接上下滑动查看，彻底避免移动端与无头浏览器中 `<iframe src="blob:...">` 白屏问题。
   - 每份附件配备「全屏查看」（支持缩放、90° 旋转、还原、左右翻页、键盘快捷键）与「下载原件」按钮，组件卸载自动释放 `URL.revokeObjectURL`。
   - `ExpenseClaimDetailPage.vue` 在默认「业务信息」主屏（草稿与详情）和「办理费用审批」全屏页均直接展示费用事由、费用明细与全部附件原图/PDF。
3. **补齐后端费用附件图片预览与全链路审批人看图权限**：
   - `services/api/src/file/file.service.ts` 在 `canPreviewPrivateFile` 中放开未移除的 `ExpenseClaimAttachment` 图片（`image/jpeg`、`image/png`、`image/webp`、`image/gif`）在线直出预览（继续走短时效票据、登录鉴权与下载审计留痕）。
   - `resolveExpenseClaimAttachmentAccess` 补齐所属项目的 `project_manager` 及 `claim.approvalInstanceId` 上当前/已冻结审批节点候选人（串行与并联均覆盖，同时保持纯技术 `super_admin`、无关人员与已移除附件 fail-closed）。
4. **明确兼任 `super_admin` 账号的审批阻断提示（保留权限分离底线）**：
   - `services/api/src/expense-claim/expense-claim-parallel-approval.ts` 与 `expense-claim.service.ts` 在 `getMine` 中识别兼任全局 `super_admin` 的账号，不再误显可点「办理审批」按钮，并返回清晰中文提示 `approval.reviewBlockedReason`。
   - `services/api/src/auth/guards/permission.guard.ts` 对持有全局 `super_admin` 的审批拦截返回明确提示「系统管理员账号不可办理业务审批，请使用纯业务岗位账号办理」。

---

## 2. 真实隔离 PostgreSQL 16 验证结果（候选 `8c0a80a620540f28c01f4a10261bf05b80dc4cfc`）

1. **多类别报销与原采购垫付实库验证**：
   - 命令：`pnpm verify:issue404-reimbursement:local`
   - 容器：一次性 `postgres:16`（`imageId=sha256:ce81150802644ddfac1db4da9e63be6f2a3818aa6ee98a7a28838aeea65dc37a`），结束后已自动销毁。
   - 结果：**3/3 PASSED**（`worktreeClean: true`，`publicTables: 341`，`enforcementTriggers: 5`，`quantityCheckConstraints: 1`，耗时 `11079ms`）。
2. **审批中心可见性与当前轮 PDF 实库 HTTP 验证**：
   - 命令：`pnpm verify:issue420-approval-center:local`
   - 容器：一次性 `postgres:16`（同上镜像），结束后已自动销毁。
   - 结果：**3/3 PASSED**（`worktreeClean: true`，`publicTables: 341`，耗时 `19347ms`）。

---

## 3. 回归单测、清单门禁与可视化核验

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 后端费用/文件/认证全量非 PG 单测（含新增用例） | `pnpm --filter @jiangkong/api exec jest --runInBand src/expense-claim/ src/file/ src/auth/ --testPathIgnorePatterns='\.pg\.'` | 45/45 套件、958/958 通过 |
| 后端核心定向单测（含新增权限、预览与审批隔离用例） | `pnpm --filter @jiangkong/api exec jest --runInBand src/file/file.service.spec.ts src/file/file-acl-hardening-514.spec.ts src/auth/guards/permission.guard.spec.ts src/approval/approval-hardening-513.spec.ts src/expense-claim/expense-claim-parallel-approval.spec.ts src/expense-claim/expense-claim.service.spec.ts` | 6/6 套件、483/483 通过 |
| 前端受影响单测（匹配 CI PR 门禁） | `pnpm --filter @jiangkong/web-admin exec vitest run --changed="origin/main" --passWithNoTests` | 73/73 文件、971/971 通过 |
| 全站发布清单与能力矩阵 | `pnpm inspect:release-manifests --skip-build` | 910 路由、394 动作、385 业务入口，全部 `ready / 0 blockers` |
| 业务语言、英文错误、CI 编排与归零安全测试 | `pnpm run check:business-language`、`pnpm --filter @jiangkong/api check:business-errors`、`pnpm test:ci-orchestration`、`business-zeroing-tool.test.cjs` | 全部通过（266/266 + 74/74） |
| 前后端类型检查、代码规范、UI 治理与构建 | `web-admin` (`typecheck` / `tsconfig.e2e.json` / `lint` / `check:ui` / `build`) + `api` (`typecheck` / `lint` / `build`) | 全部通过 |
| 桌面端（1366×900）与移动端（390×844）Playwright 实屏渲染核验 | 无头 Chromium 渲染真实构建产物 `apps/web-admin/dist`（审批页、全屏弹窗、草稿自动上传、兼任管理员提示） | 图片与 PDF.js Canvas 直显清晰、零横向溢出 |

---

## 4. 未覆盖边界

- 本次未修改 Prisma Schema 或迁移，未触发全量 362 迁移重放；合入 `main` 后由 GitHub CI 自动复验完整 `postgresql16-core-gate` 与全量测试。
- 生产环境的 `super_admin` 独立拆号需由业务所有者按操作步骤在生产系统后台完成。
