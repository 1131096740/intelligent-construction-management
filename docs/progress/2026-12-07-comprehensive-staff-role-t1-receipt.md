# 新增「综合部综合员」（`comprehensive_staff`）角色与第 361 号迁移 T1 验证回执

- 日期：2026-12-07
- 分支：`feat/comprehensive-staff-role`（基于 `origin/main` `ca21f6285`）
- 代码候选 SHA：`87fad00e39aa4cd25aaabe19212fa95c19064261`（本回执为纯文档追加提交，相对该 SHA 无源码、Schema 或迁移变更）
- 验证分档：`验证分档: T1`（由 `pnpm verify:verification-tier:local` 自动判定）
- 外部影响：本分支验证未执行任何生产写入、生产迁移或外部云写入。

---

## 1. 交付范围与权限边界（已按方案 B 落地）

1. **新增正式岗位 `comprehensive_staff`（综合部综合员）**：
   - 第 361 号幂等迁移：`services/api/prisma/migrations/20261207160000_comprehensive_staff_position/migration.sql`（`ON CONFLICT ("key") DO NOTHING`），同步更新 `seed.cjs`、动态门禁基线（`360 -> 361`）与前后端角色显示名称。
   - 双范围岗位声明（`DUAL_SCOPE_ROLE_KEYS`）：支持公司级与项目级（如保留 6 个启用项目 + 花名册归属）同时合法配置，且保持在 `ORDINARY_EMPLOYEE_ROLES` 内（董事长与综合部主管均可直接管理）。
2. **方案 B 授权项**：
   - 费用报销 / 借款 / 零星费用本人起草与提交（`expense_claim.create` / `expense_claim.submit`）；
   - 综合采购查看、已批采购实际批次登记/修改、已批综合采购归档（不含综合采购审批、不含综合采购付款发起/撤销）；
   - 往来单位基础资料创建与版本维护（`business_party.create`）；
   - 合同与结算台账只读查看（`CONTRACT_LEDGER_READ_ROLE_KEYS` / `ContractReadService` 全量台账只读；不开放项目经营总览、不开放合同归档敏感附件下载、不开放台账敏感导出）。
3. **严格排除的高风险权限**：
   - 不含任何审批权（合同/用章/结算/付款/报销/综合采购/零星采购/本金退回）；
   - 不含入职审核与组织人员管理权；
   - 不含资金账户、出纳付款、财务记账、历史费用管理、审计日志与档案库权限。

---

## 2. 真实隔离 PostgreSQL 16 验证

1. **第 361 号迁移幂等与权限完整性实库验证**（一次性 `postgres:16` 容器，校验后已通过 `docker rm --force --volumes` 自动清理容器与匿名卷）：
   - 对空库 `prisma db push` 后连续执行两次 `20261207160000_comprehensive_staff_position/migration.sql` 均通过；
   - 校验 `"Position"` 写入 `key = 'comprehensive_staff'`、`name = '综合部综合员'`；
   - 在真实 PG16 中创建合成「综合部综合员」账号并授予公司级 + 6 个启用项目 `comprehensive_staff` 岗位与花名册，运行已编译 `OrganizationService.getPermissionIntegrity()` 返回 `blockingIssues: 0, warningIssues: 0`。
2. **`#403` 实际采购批次与分期付款实库验证**：
   - 命令：`pnpm verify:issue403-actual-purchase:local`
   - 结果：**3/3 PASSED**（`durationMs: 23429`，一次性 `postgres:16` 容器已自动清理）。

---

## 3. 单测、静态门禁与全站发布清单

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 共享领域包全量单测与构建 | `pnpm --filter @jiangkong/shared-domain test && pnpm --filter @jiangkong/shared-domain build` | 33/33 套件、273/273 用例通过 |
| API 组织/往来单位/统一录入/实际采购/综合采购/合同只读回归 | `pnpm --filter @jiangkong/api exec jest --runInBand src/organization/organization-management-policy.spec.ts src/organization/organization.service.spec.ts src/organization/organization-role.service.spec.ts src/organization/permission-impact.service.spec.ts src/organization/permission-impact-addition.service.spec.ts src/business-party/business-party.service.spec.ts src/business-entry-definition/business-entry-definition.service.spec.ts src/actual-purchase/actual-purchase-batch.service.spec.ts src/general-procurement/general-procurement-request.http.spec.ts src/contract/contract-read.service.spec.ts` | 10/10 套件、453/453 用例通过 |
| Web Admin 路由/导航/往来单位结构单测 | `pnpm --filter @jiangkong/web-admin test -- --run src/routes/index.test.ts src/app/business-navigation.test.ts src/pages/business-parties/business-party-create.structure.test.ts` | 3/3 套件、65/65 用例通过 |
| 全仓类型检查 | `pnpm typecheck` | `shared-domain` / `web-admin` / `api` 全部通过 |
| 前后端 Lint 与 UI 规范 | `pnpm --filter @jiangkong/web-admin lint && pnpm --filter @jiangkong/api lint && pnpm --filter @jiangkong/web-admin run check:ui` | 0 errors，UI 与业务语言规则通过 |
| 迁移基线与 CI 编排门禁单测 | `pnpm check:migration-baseline` + CI 编排 9 份 `node --test` | 361 基线 `clean`（`drift: []`）；265/265 通过 |
| 全站路由 / Wrapper / 页面动作 / 能力矩阵 / 可填写入口清单 | `inspect-whole-site-*` + `inspect:user-fill-entry-inventory` + `check:business-language` | 939 路由、389 动作、0 blockers、0 unclassified |

---

## 4. 未覆盖边界与后续步骤

- 本地尚未推送远端或运行 GitHub 全量 CI，也尚未对生产库执行第 361 号迁移与发版；
- 经所有者确认后，将推送分支、提 PR 等 GitHub 全量 CI 全绿合并 `main`，再按生产发布流程（上线前备份 -> 增量迁移 `360 -> 361` -> 发版验收 -> 将路雪娟从过渡「普通员工」切换为「综合部综合员（公司级 + 6 个启用项目）」）完成闭环。
