# 2026-12-08 费用报销并联审批岗位影响预览修复 T1 验证回执

- 日期：2026-12-08
- 分支：`fix/parallel-expense-permission-impact`
- 代码候选 SHA：`8974d4ddf510cbde18c459eda37df737791f386a`（本回执为纯文档追加提交，相对该 SHA 无源码、Schema 或迁移变更）
- 验证分档：`验证分档: T1`（由 `pnpm verify:verification-tier:local` 自动计算，触发关键词 `permission`）
- 外部影响：零生产操作、零数据库 Schema/迁移变更、零前端变更。

## 1. 根因与修复范围

- 生产环境给独立技术管理员账号预演新增 `super_admin` 岗位时，`POST /api/organization/role-additions/preview` 对并联审批中的费用报销单（`BX-20261208-001`）误报 `invalid_approval_instance_data`。
- 根因：`PermissionImpactService` 的 `collectRelevantAdditionNodes` 未跳过并联审批已完结节点，`collectRelevantRemovalNodes` 仅对 `general_procurement` 跳过已完结并联节点而漏掉了 `expense_claim`；当并联报销单出现后置节点（如财务主管）先于前置节点（如项目经理）批准时，`parseNodeAt` 遇到已完结节点返回 `null`，误判为数据不完整并全公司阻断新增/撤销岗位。
- 修复：在 `services/api/src/organization/permission-impact.service.ts` 抽取统一辅助函数 `collectCandidateNodeIndexes`，对 `usesProcurementFrozenCandidates(businessType) && isParallelApprovalRound(frozenNodes)`（覆盖 `general_procurement` 与 `expense_claim`）仅扫描 `activeApprovalNodeIndexes` 返回的未完结并联职责；若在途并联实例无任何待办职责（全完结畸形数据）仍严格返回 `null`（fail-closed）。

## 2. 验证结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 组织与权限影响全量单测（含新增并联报销新增/撤销/畸形 fail-closed 用例） | `pnpm --filter @jiangkong/api exec jest --runInBand src/organization/` | 11/11 套件、289/289 通过 |
| 隔离 PostgreSQL 16 审批中心实库校验 | `pnpm verify:issue420-approval-center:local` | 3/3 PASSED（`postgres:16` 一次性容器自动销毁） |
| 英文业务错误检查、ESLint、API 构建 | `check:business-errors`、`eslint`、`@jiangkong/api build` | 全部通过 |

## 3. 未覆盖边界

- 未修改 Prisma Schema 或迁移；合并 `main` 后由 GitHub CI 复验完整 13 项门禁（含 3 组真实 PostgreSQL 16 核心门禁与 P0 浏览器冒烟）。
