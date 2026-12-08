# 2026-12-08 受控「未签合同急付 / 待补合同暂付款」（#560）T1 验证回执

- 日期：2026-12-08
- 关联 Issue：`#560`（阶段二，未签合同先付款的受控特批与三出口核销闭环）
- 分支：`feat/560-temporary-contract-advance`（基于阶段一 `#559` 分支演进，待 `#570` 合入 `main` 后收口推送提 PR）
- 数据库迁移基线：推进至 **368**（基于 `origin/main` 367 号现金账户付款主体迁移之上新增 `20261208180000_temporary_contract_advance`，Checksum `1cf9eb3cd796c1d93a08b05a7720b9194127ef4403aaee8b8c8106f20dc62f15`，`CANDIDATE368 = bcf756222bb7b113d29ecf93e50bebfbc605868914a7a1db32f3755ee41b610b`）
- 验证分档：`验证分档: T1`（由 `scripts/verify-verification-tier.mjs --explain` 自动判定，触发 `migrations/`、`schema.prisma`、`payment`、`approval`、`contract`、`ledger`）
- 外部影响：零生产服务器/生产库/COS 操作；仅在独立工作树本地验证；纯增量新增 6 张业务表、只增触发器、文件绑定专用物理守卫（`jg_guard_temporary_advance_file_binding_v1` + `FileObject` RESTRICT 外键），零改动 8 张 SHA-256 锁定核心表与密封的 `jg_file_business_binding_columns()` 闭包。

## 1. 变更范围摘要

- **数据库迁移 366 与基线门禁**（`services/api/prisma/schema.prisma`、`services/api/prisma/migrations/20261208180000_temporary_contract_advance/migration.sql`、`database-dynamic-gate-manifest.json`、`dynamic-gate-353.cjs`、`local-staged-tail-qualification.cjs`、`run-database-dynamic-gate-local.cjs`）：
  - 新增 6 张纯增量表：`TemporaryContractAdvance`、`TemporaryContractAdvanceAttachment`、`TemporaryContractAdvanceExecution`、`TemporaryContractAdvanceContractConversion`、`TemporaryContractAdvanceRefund`、`TemporaryContractAdvanceExpenseConversion`。
  - 增加金额守恒 CHECK 约束（`converted + refunded + expenseConverted <= paid`）、3 张财务事实子表的不可篡改 append-only 触发器（`jg_temporary_contract_advance_fact_append_only_v1`）、`ProjectFundingAllocation` 的 `temporary_contract_advance_execution` 枚举扩展、`PaymentRequest` 预付款余款撤回约束扩展，以及 `jiangkong_runtime` / `jiangkong_backup_reader` 最小权限授权。
- **共享领域与权限治理**（`packages/shared-domain/src/temporary-contract-advance.ts`、`permissions.ts`、`navigation-access.ts`、`operating-projection-export.ts`、`contract-relationship.ts`）：
  - 定义 7 项岗位动作（`temporary_contract_advance.{read,create,approve,execute,bind_contract,refund,convert_expense}`）、固定侧边栏入口 `temporary_contract_advance`、NFKC 去空白归一化收款方名称防绕过规则及完整前后端共享读模型类型。
- **后端核心域与全链路接入**（`services/api/src/temporary-contract-advance/*`、`operating-ledger/*`、`operating-projection/*`、`project-funding/*`、`payment/*`、`settlement/*`、`contract/contract-read.service.ts`、`approval/*`、`me/me.service.ts`、`file/file.service.ts`、`operational-write-freeze/operational-write-freeze.registry.ts`）：
  - **四岗位全链路串行特批**：`项目经理 → 合同部主管 → 财务主管 → 董事长/总经理（OR 签）`，必传至少 1 份急付依据附件、拟签合同事项、急付原因与预计补签日期，支持退回修订、撤回、放弃与自审二次确认。
  - **超期红警与同项目拦截（所有者拍板：仅拦截同一个项目）**：超过 `expectedSignDate` 未核销自动标红展示超期天数；同一项目内同一收款方（按合作单位 ID / 信用代码 / NFKC 归一化名称同源判定）存在超期未核销暂付款时拦截新增或重提，其他项目不受影响。
  - **严格账务口径**：实付扣减 `ProjectFundingAllocation` 并在 `OperatingLedger` 仅记 `company_project_funds_decrease` + `receivable_increase`，**不提前确认项目成本（`confirmed_cost = 0`）**。
  - **三出口灵活核销（支持全额或分批组合，余额归零自动闭环）**：
    1. **补签合同转挂（主出口）**：绑定同项目同我方主体已生效正式合同，沿用原打款凭证与日期、绝不重复扣减资金，仅冲减暂付往来 `receivable_decrease`；自动计入 `#559` 合同预付容量与 30% 预警、透出至合同详情并被后续正式结算自动优先抵扣。
    2. **对方退款核销**：财务凭银行退款回单登记，`ProjectFundingAvailabilityService.reverseExecution` 同步恢复项目可用资金，经营账记 `company_project_funds_increase` + `receivable_decrease`（零成本）。
    3. **转为无合同项目费用**：经「财务主管 → 董事长/总经理（OR 签）」二级审批通过后，经营账一次性确认项目成本 `confirmed_cost` 并冲减暂付往来 `receivable_decrease`，绝不重复扣减现金。
- **前端工作台、详情核销页与全站治理**（`apps/web-admin/src/api/temporary-contract-advance.api.ts`、`pages/temporary-contract-advances/TemporaryContractAdvanceListPage.vue`、`TemporaryContractAdvanceDetailPage.vue`、`routes/route-records.ts`、`scripts/lib/temporary-contract-advance-page-action-proof.mjs` 及 5 份全站能力清单）：
  - 财务岗侧边栏新增「待补合同暂付款」入口（桌面与移动端响应式统一），支持 KPI 汇总与超期红警条、弹窗发起、四级特批办理、财务实付密码确认、三出口核销操作与历史留痕，全部遵循 TDesign + `--jg-*` 设计 token。

## 2. 验证结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 共享领域测试、规范与构建 | `pnpm --filter @jiangkong/shared-domain test && lint && build` | 38 文件 / 301 用例通过，0 错误 |
| 后端类型检查、规范、中文错误与构建 | `pnpm --filter @jiangkong/api typecheck && lint && check:business-errors && build` | 0 错误、0 警告（1132 文件通过） |
| 后端核心与回归单测 | `temporary-contract-advance.domain.spec.ts`、`operating-ledger.module.spec.ts`、`contract-advance-capacity.spec.ts`、`payment.*`、`contract-read.service.spec.ts`、`operational-write-freeze.*`、`me.service.spec.ts`、`approval-progress.service.spec.ts`、`file.service.spec.ts`、`database/dist-build-purity.spec.ts` | 全部通过，0 失败 |
| 真实隔离 PostgreSQL 16 + 迁移 366 原文部署 + 受限角色 `jiangkong_runtime` 全链路验收 | `node .../scratch/run-issue560-pg16-verify.cjs` 运行 `services/api/src/temporary-contract-advance/temporary-contract-advance-560.http.pg.spec.ts` | **PASSED**：迁移 366 SQL 原文在 365 守卫之上一次部署成功；覆盖附件校验、四级串行特批与越级 403 拦截、15 万元实付零成本、append-only 防篡改触发器、超期红警与同项目同收款方 NFKC 绕过拦截（409）/ 跨项目放行（201）、出口一转挂 10 万元（含 33.33% 红警、合同详情透出与 16 万元已签结算自动抵扣）、出口二退款 3 万元恢复项目资金、出口三 2 万元二级审批转费用一次性计成本并自动闭环解除拦截、以及迁移 366 放开 `#559` 合同预付款余款撤回；容器与匿名卷清理已回执核验 |
| 前端全量单测、类型、UI 治理与构建 | `pnpm --filter @jiangkong/web-admin test && typecheck && check:ui && build` | 231/231 文件、1922/1922 用例通过，0 错误，`check:ui` 通过，生产构建成功 |
| 迁移基线、动态门编排与全站五清单 | `check:migration-baseline`、`test:ci-orchestration`、`check:business-language`、`inspect:user-fill-entry-inventory`、全站 5 份 manifest `--check --require-ready` | 366 迁移零漂移；`test:ci-orchestration` 全量 266/266 通过（含动态门与基线 104/104）；用户入口清单 400 业务动作 0 阻塞；全站 823 路由 / 720 封装 / 409 页面动作 / 0 阻断 |

## 3. 遗留与后续动作

- 需待一期 PR `#570`（`#559`）经所有者确认合入 `main` 后，再将本分支推送至远端并创建 `#560` PR（PR 正文携带 `验证分档: T1` 与 `Closes #560`），由 GitHub CI 完成最终全矩阵复验。
- 本次变更新增数据库迁移 366，正式上线 `jgzg-prod` 前仍须遵循单人安全运维流程（先备份、跑完发布门禁、获所有者明确确认后再执行生产部署与迁移）。
