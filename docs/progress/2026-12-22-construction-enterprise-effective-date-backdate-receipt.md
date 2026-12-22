# 施工企业生效日向前调早（迁移 `#414`）验证回执

- **日期**：2026-12-22
- **分支**：`fix/construction-enterprise-effective-date-backdate`
- **代码候选 SHA**：`fd04a956e1f82cffd956cf4767c138e6fa8f83a7`（本回执提交紧随其后）
- **验证分档**：`T1`（包含数据库迁移 `#414` 与资金/结算路径错误提示修订）

## 1. 改动范围

1. **数据库迁移 `#414`（向后兼容，无表结构/列破坏）**：
   - 新增 `services/api/prisma/migrations/20261222010000_allow_backdating_construction_enterprise_effective_from/migration.sql`：
     - 更新 `"protectLockedProjectConstructionEnterprise"()`：保留对已锁定项目的删除、换企业、改快照、改 `endedAt` 及向后推迟生效日的强拦截；仅放行当前活跃外部施工企业（`assignmentKind = 'external_affiliate'` 且 `endedAt IS NULL`）在不改任何身份字段的前提下将 `effectiveFrom` 严格向前调早。
     - 更新 `"validateProjectConstructionEnterprisePeriod"()`：新增防重叠校验，阻止将生效日调早至历史已结束施工企业记录的 `endedAt` 之前（`SQLSTATE 23514`）。
   - 同步 6 处迁移基线文件至 `#414`（`database-dynamic-gate-manifest.json`、`dynamic-gate-353.cjs`、`local-staged-tail-qualification.cjs`、`run-database-dynamic-gate-local.cjs`、`pol21-cross-domain-acceptance.mjs`、`wave3b-ops-iac.test.mjs`）。
2. **后端接口与报错提示优化**：
   - 新增 `PATCH /projects/:projectId/construction-enterprise/effective-date`（权限沿用 `@RequireProjectRole("project.master_data.manage")` + 事务内 `masterDataAccess.assertCanMaintain`，并登记至 `PROJECT_NON_FINANCE_WRITE_ACTIONS`）。
   - 事务内强制：仅允许外部施工企业项目、仅允许严格早于当前生效日、不得与历史施工企业记录重叠、写入完整 `AuditLog`（`project.affiliate_assignment.adjust_effective_date`）。
   - 修正 `resolveProjectAffiliateForDate` 报错提示：明确展示项目施工企业当前生效日并指向真实页签 **「项目设置」**。
3. **前端项目设置页**：
   - 在 `ProjectOperatingProfilePanel.vue` 的「总包主体与承包模式」生效日旁为具备 `canManageMasterData` 权限的管理者新增 **「提前生效日」** 入口与 TDesign 弹窗（禁选同日及更晚日期、必填调整原因、提交后刷新经营档案）。
   - 同步全站路由/API/页面动作/能力清单。

## 2. 验证命令与结果

| 检查项 | 命令摘要 | 结果 |
| --- | --- | --- |
| 后端定向单测（含权限、审计、迁移 `#414` 基线与错误提示） | `pnpm --filter @jiangkong/api exec jest --runInBand src/project/project-affiliate-management.spec.ts src/project/project-owner-settlement-payment.spec.ts src/project/project-stage-d-capability.controller.spec.ts src/project/project.controller.spec.ts src/database/construction-enterprise-effective-date-migration.spec.ts src/database/project-fund-plan-migration.spec.ts` | 通过（6 套件，150/150） |
| 前端单测与组件测试 | `pnpm --filter @jiangkong/web-admin exec vitest run src/api/project-operating-profile.api.test.ts src/pages/projects/components/project-masterdata.component.test.ts src/pages/projects/components/project-operating-profile-readonly.test.ts src/pages/projects/project-operating-overview.structure.test.ts` | 通过（4 套件，46/46） |
| Web / API 静态门禁 | `web-admin typecheck/lint/check:ui`；`api typecheck/lint/build`；`check:business-language`；`check:architecture-boundaries` | 全部通过（0 新增违规） |
| 迁移基线与全站发布清单 | `pnpm check:migration-baseline`；`node scripts/inspect-release-manifests.mjs --skip-build`；`pnpm test:ci-orchestration` | 全部通过（0 阻塞，293/293） |
| 真实隔离 PostgreSQL 16 触发器验证 | 一次性本机 `postgres:16` 容器推送完整 schema + 安装迁移 `#414` 触发器，实测 7 项不变量（锁定后前移通过、后移被拒、篡改名称被拒、早于历史结束日被拒、边界日通过、改 `endedAt` 被拒、删除被拒）+ 验证容器与匿名卷 0 泄漏 | 通过（7/7，0 容器/卷残留） |

## 3. 未覆盖边界与后续门禁

- 本机直接执行 `run-database-dynamic-remaining-local.cjs --group participant_history_integrity` 在历史迁移 `#221`（`20261110020000_contract_direct_archive_intent_source_v1`）处遇到本地测试环境夹具差异未跑完全 414 步顺序重放；待推送建 PR 后，由 GitHub Actions 完整 CI 与 `main` 合并后全量 PG16 门禁完成全序 414 迁移复验。
- 未执行生产服务器或生产数据库写入；待 PR 合并且 `main` 全量 CI 绿灯并获所有者明确确认后，再执行生产发布。
