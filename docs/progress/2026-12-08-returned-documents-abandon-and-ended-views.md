# 2026-12-08 全站退回修改单据支持发起人与管理员放弃清理及「已结束」视图（T1 验证回执）

- **分支**：`feat/returned-documents-abandon-and-ended-views`（临时工作树 `/Users/leoyang/Projects/建工智管-wt-returned-abandon`）
- **基线**：`125303bc7`（`origin/main`，已变基合入 `#574` / `#579` / `#570` / `#578`）
- **代码候选 SHA**：`796e453ed`
- **变更分档**：`T1`（由 `node scripts/verify-verification-tier.mjs --explain --declare T1` 自动计算并确认，改动 52 个代码/清单/测试/回执文件）
- **数据库迁移**：+1 新增迁移（`services/api/prisma/migrations/20261208190000_general_procurement_abandoned_status/migration.sql`，总迁移数 366 -> 367），仅扩展 `GeneralProcurement_request_protocol_check` 允许 `status = 'abandoned'`，既有 `GeneralProcurement_request_protocol_guard` 触发器在放弃后自动冻结单据内容。

## 改动摘要

1. **统一管理员清理鉴权与守卫**
   - 新增 `services/api/src/auth/super-admin-check.ts`（`isActiveSuperAdmin`）与 `services/api/src/auth/decorators/allow-super-admin-cleanup.decorator.ts`（`@AllowSuperAdminCleanup()`）。
   - 在 `services/api/src/auth/guards/permission.guard.ts` 中，仅对声明 `@AllowSuperAdminCleanup()` 的清理端点在常规项目角色校验未命中时放行在职 `super_admin`，不污染 `ACTION_REQUIRED_ROLES` 业务角色矩阵。
2. **新增「退回后放弃申请」与「已结束」普通用户可见留痕的 3 个模块**
   - **费用报销 / 零星费用 / 暂支备用金（`ExpenseClaim`）**：新增 `POST /expense-claims/:claimId/abandonment`，退回待修改单据（含报销、零星费用及 `#578` 恢复的暂支备用金）可由发起人/经办人或系统管理员转为 `voided` 移出主台账并保留完整审批与审计留痕；台账新增「已结束」视图，普通用户按原有读权限可见；详情页新增「放弃申请」二次确认弹窗与状态横幅。
   - **综合采购（`GeneralProcurement` v1 & v2）**：新增迁移允许 `abandoned` 状态与 `POST /general-procurements/:id/abandonment`，退回待修改单据可由发起人或系统管理员放弃移出主台账并由数据库触发器冻结正文；台账默认排除已放弃单据并新增「已结束」标签页（普通用户按原有读权限可见）；详情页补齐「放弃申请」入口与只读展示。
   - **历史合同接管（`ContractSimpleTakeover`）**：新增 `POST /contract-takeovers/simple/:takeoverId/abandonment`；从未提交核对的本人纯净草稿通过受限角色可执行的 `SECURITY DEFINER` 函数 `public.jg_delete_unsubmitted_takeover` 物理删除并写审计日志；已流转/退回修改的历史合同由创建人或系统管理员转为 `abandoned`（同步结束关联 `ContractVersion` 并作废草稿 `PaymentTermsVersion`），移出主台账并在「已结束」标签页按原有读权限展示。
3. **补齐既有 4 个业务域的管理员清理能力与首页退回待办过滤**
   - **合同（`Contract`）**：合同草稿/退回放弃接口支持在职 `super_admin` 执行 `abandon_application`，退回与「已结束」列表视图保持普通读者按权限可见。
   - **付款申请（`PaymentRequest`）**：`abandonReturnedRequest` 与付款读取/详情支持在职 `super_admin` 清理退回申请；「已结束」视图普通读者按原有权限可见。
   - **零星采购申请（`SpotProcurement`）**：退回后有审批历史的单据允许在职 `super_admin` 执行 `abandon_application`。
   - **零星材料采购付款（`SpotProcurementPayment`）**：保留原退回记录不可变终态（已在已结束视图），克隆生成的待修改草稿除经办人可放弃外，亦支持在职 `super_admin` 作废移出主台账。
   - **首页退回待办（`services/api/src/me/rejected-approval-work-items.ts`）**：防御性过滤已作废/已放弃单据，确保放弃后立即从首页待办消失。
4. **全站接口与页面动作清单同步**
   - 补齐 `docs/product/manifests/web-page-actions.registry.json`（+4 动作）与 `docs/product/manifests/route-usage.registry.json`（815 -> 818 路由），并全量重生成且通过发布清单门禁。

## 验证命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 变更分档校验 | `node scripts/verify-verification-tier.mjs --explain --declare T1` | 通过（`T1 ✓`，52 个改动文件） |
| 真实隔离 PG16 受限角色迁移/约束/触发器验证 | 一次性 `postgres:16-alpine` 容器按序重放迁移并应用 `20261208190000_general_procurement_abandoned_status`，切换无 `DELETE` 权限的 `jiangkong_runtime` 角色实测 | 通过（`MIGRATION_APPLIED_OK`；综合采购 v1/v2 `returned -> abandoned` 成功且触发器冻结内容；直接 `DELETE` 被拒 `42501`；费用报销 `draft -> voided`、历史合同接管 `needs_supplement -> abandoned`、未提交草稿 `jg_delete_unsubmitted_takeover` 返回 `TRUE` 并写审计日志；容器已由 `trap EXIT` 自动清理） |
| 真实隔离 PG16 官方 E2E（变基后干净 SHA `796e453ed` / `a25b391c8`） | `pnpm verify:issue404-reimbursement:local`（`796e453ed` 基线）与 `pnpm verify:contract-simple-takeover:local`（`a25b391c8` 基线） | 全部通过（分别为 3/3 耗时 `9.2s`、4/4 耗时 `14.6s`，`worktreeClean: true`，容器已自动清理） |
| 真实隔离 PG16 官方回归（变基前同功能代码 `ed2b318f0`） | `pnpm verify:issue421b-four-ledger:local` / `pnpm verify:issue420-approval-center:local` | 全部通过（分别为 5/5、3/3；容器已自动清理） |
| API 变基后定向单测回归 | `pnpm --filter @jiangkong/api exec jest --runInBand src/returned-abandonment.spec.ts src/auth/super-admin-check.spec.ts src/auth/guards/permission.guard.spec.ts src/expense-claim/expense-claim.service.spec.ts`（及付款/合同 588 用例与此前全受影响 16 套 1,148+ 用例） | 全部通过（0 失败） |
| Shared Domain & Web Admin 单测回归 | `@jiangkong/shared-domain test`（38 套 301 用例）与变基后 Web Admin 11 套 42 用例（含 `#578` 借款面板与本批新增/扩展结构门禁；此前 13 套 137 用例全过） | 全部通过 |
| 发布清单全量门禁 | `pnpm inspect:release-manifests --skip-build` | 通过（10/10 ready，818 路由，405 动作，0 阻塞，0 未分类） |
| 类型检查 / Lint / UI 规则 / 业务语言 / 前后端构建 | `@jiangkong/api typecheck`、`@jiangkong/web-admin typecheck`、`@jiangkong/api build`、`@jiangkong/web-admin build`、`@jiangkong/web-admin check:ui`、`pnpm check:business-language`（及变基前双端 `lint`） | 全部通过（0 错误） |

## 未覆盖边界与说明

- `SignedContractSettlement`（结算补录）受既有数据库哈希锚定函数约束且未确认记录默认不污染正式主台账，本轮未修改其 SQL 函数。
- `pnpm verify:issue403-actual-purchase:local` 的用例 1 存在 `main` 上既有前置失败（历史预期 4 节点 `[1,2,3,4]` 与现行去除副总审批后的 3 节点 `[1,2,3]` 不一致，与本轮改动无关；其用例 2、3 均通过）。
- 本轮未执行真实短信发送（`smsProvider: DISABLED`）及全站 Playwright 浏览器端到端套件；推送分支并提 PR 后将由 GitHub CI 自动覆盖全量门禁。
- 本轮未对腾讯云生产服务器（`jgzg-prod`）、生产数据库或腾讯云 COS 执行任何写入操作；等待所有者明确确认后再推进 PR 合并与正式发布。
