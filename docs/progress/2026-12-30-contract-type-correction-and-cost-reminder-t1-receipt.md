# 已生效零业务合同类型受控纠偏与直付防漏成本提醒（T1 回执）

- 日期：2026-12-30
- 分支：`feat/contract-zero-activity-type-correction`（已同步合入 `origin/main` `802679d39`，保留 `#1039`/`#1040` 与迁移 `#428` 全部改动）
- 验证分档：`T1`（涉及数据库迁移 `#429`、已生效合同 `Contract`/`ContractVersion` 受控写操作、`ContractWorkCompletionFact` 触发器守卫、直付成本防漏汇总与受限角色 `jiangkong_runtime` 真实 PG16 闭环验证）
- 关联活文档：[docs/specs/contracts-and-settlements.md](../specs/contracts-and-settlements.md)

## 候选改动范围

1. **数据库迁移 `#429`**（`services/api/prisma/migrations/20261230180000_work_completion_fact_serial_trigger_alignment/migration.sql`，严格排在 `#1040` 迁移 `#428` `20261230160000_audit_2d_spot_opening_paid_and_public_cash_refund_guards` 之后）：
   - 单事务幂等前向迁移，零数据行改写；零触碰 8 张 SHA-256 闭包锁定表与 `jg_file_business_binding_columns()`；
   - `CREATE OR REPLACE FUNCTION public.jg_check_contract_work_completion_fact_v1()` 保留原函数 OID、`SECURITY INVOKER`、`SET search_path = pg_catalog, public, pg_temp`、触发器绑定（`ContractWorkCompletionFact_approval_guard`）与 `REVOKE ALL ... FROM PUBLIC`；
   - 对齐迁移 `#417`/`#418` 的 `jg_contract_work_completion_approval_v1()`：同时兼容新串行岗序（`0=project_manager -> 1=contract_director -> 2=finance_director`）与历史冻结岗序（`0=contract_director -> 1=project_manager -> 2=finance_director/finance_staff`），核验 `ApprovalInstance.frozenNodes` 三节点均记录有效 `approvedRoleKey`，核验 `ApprovalActionLog` 无 `reject`/`withdraw`、所有 `approve`/`return_to_previous` 角色匹配冻结岗、且满足退回上一节点重审守恒关系（`approve(0)=1+return(1)`、`approve(1)=1+return(2)`、`approve(2)=1`），不再写死 `count(*)=3` 误杀重审记录；
   - 同步更新全部 5 份迁移基线文件（`database-dynamic-gate-manifest.json`、`dynamic-gate-353.cjs`、`local-staged-tail-qualification.cjs`、`run-database-dynamic-gate-local.cjs`、`scripts/lib/pol21-cross-domain-acceptance.mjs`）对齐 `#428` 并顺延至 `429`。
2. **受控类型纠偏与直付防漏成本提醒（共享域 + 后端 + 前端）**：
   - `ContractTypeCorrectionService`：在任全局 `contract_director` 双检（严禁 `super_admin` 与分项目主管）、锁外 bcrypt 二次密码校验、`Serializable` + 先 `Contract` 后 `ContractVersion` `FOR UPDATE`、11+ 张下游零业务阻断守卫、原子同步 `Contract.contractTypeKey` / `ContractVersion.settlementMode*` / `draftData` 并记不可变 `AuditLog`（`contract.effective_type.correct`）；
   - `ContractReadService` 与 `project-operating-read.ts`：防漏成本提醒（`directPaymentCostReminder` 与 `directPaymentUnconfirmedCostSummary`）按同合同**全部版本 id** 汇总已确认 `ContractWorkCompletion`，防止直付合同正式变更升版（v1 -> v2）后漏算 v1 已入账履约成本；扣除退款与已确认更正并排除历史接管期初已付；
   - `EffectiveContractTypeCorrection.vue`、`ContractDetailPage.vue`、`ProjectDirectPaymentCostAlert.vue` 与 `contract-detail.api.ts`：补齐提交前新鲜读取服务端能力预检（`correctEffectiveContractTypeWithCapability`）、响应类型字段与后端严格对齐、移除冗余 `:message` prop，并完成全站页面动作/路由/能力矩阵清单同步。

## 实测命令与结果

- **迁移基线、受限角色权限与 CI 编排**：
  - `pnpm check:migration-baseline`：**PASS**（429 份迁移，0 漂移，终点 `20261230180000_work_completion_fact_serial_trigger_alignment`，SHA-256 `ae2f135206ad70767783b9800c0a62c9845ecc896e4b8ba364f4fad28c886a19`，`CANDIDATE429` `a12f72f22ff54a00e69fbbd1c6f4793d5f1cbaf706fe043cc88d90118899ecb2`）；
  - `node scripts/inspect-pol21-cross-domain-acceptance.mjs --check --require-ready`：**PASS**（15/15 mainlines）；
  - `pnpm test:ci-orchestration`：**PASS**（268/268）；
  - `node services/api/prisma/run-runtime-role-grants-local.cjs`：**PASS**（`staticScanInvokedFunctions: 89`, `staticScanUngranted: 0`, `verifiedFunctionCount: 32`, `liveCallsVerified: 34`, `cleanupVerified: true`）。
- **全站发布清单与架构/语言/UI 门禁**：
  - `node scripts/inspect-release-manifests.mjs --check`：**11/11 全绿**（904 路由、779 Web API 包装器 / 841 绑定、607 页面动作 0 阻断、904 路由用途 0 未分类、用户可填写入口 590 业务动作 0 阻断、合同工作台能力矩阵 matched、POL-21 ready、POL-23 ready、34 合同写权威路由 ready、全站能力矩阵 904 路由 0 阻断）；
  - `pnpm check:business-language` / `pnpm check:architecture-boundaries`（1,683 文件 0 新增违规）：**PASS**；
  - `pnpm verify:verification-tier:local`：自动判定 `T1`（53 个改动文件；提 PR 时正文声明 `验证分档: T1`）。
- **共享域、后端与前端单测及构建**：
  - `pnpm --filter @jiangkong/shared-domain build && pnpm --filter @jiangkong/shared-domain test`：**PASS**（42 文件，396/396）；
  - `@jiangkong/api` `typecheck`（`NODE_OPTIONS=--max-old-space-size=8192`）& `lint`：**PASS**；
  - `@jiangkong/api` 受影响 11 组 Jest 套件（含 `contract-type-correction`、`contract-read`、`contract.controller`、`contract.service`、`contract-work-completion*`、`payment-plan-candidate`、`payment-read`、`project-operating-read` 及 `audit-2d-migration-428`）：**PASS**（11/11，608/608）；
  - `@jiangkong/web-admin` `typecheck` / `lint` / `check:ui --strict-baseline`（324 文件，0 违规 0 棘轮超限）/ `test`（518 文件，3,500 用例）/ `build`：**全部 PASS**。
- **真实隔离 PostgreSQL 16（受限非超级用户 `jiangkong_runtime`，重放至迁移 `#429`）**：
  - 迁移 `#429` 双次幂等执行与目录校验：**PASS**（`28873|false|false|1`，OID `28873` 保持不变、`prosecdef=false`、`public` 无 `EXECUTE`、`ContractWorkCompletionFact_approval_guard` 触发器绑定保持一致）；
  - `services/api/src/database/contract-type-correction.pg.spec.ts`：**PASS（1/1，9,925 ms）**（完整验证 `other -> general_direct_payment` 正向纠偏、全部 403/400/409 越权与非零下游守卫、真实实付 ¥6,000 触发单合同与项目防漏提醒、3 岗串行履约确认含 `return_to_previous` 退回上一节点再重审终审通过、`OperatingSourceReplayService.compareProject()` 零差异、提醒自动清零，以及 `general_direct_payment -> other` 反向纠偏恢复已签结算闭环）；
  - `services/api/src/database/other-contract-unification.pg.spec.ts`：**PASS（1/1，2,726 ms）**。

## 一次性 Docker 容器与匿名卷清理验证

- 严格遵循 [docs/runbooks/local-development-docker-cleanup.md](../runbooks/local-development-docker-cleanup.md)，本轮所有一次性 `postgres:16` 测试容器（包括 `run-runtime-role-grants-local.cjs` 容器 `7c1b1c1dfee2...` / 匿名卷 `d86bbb0690e0...`，以及 429 迁移双 PG16 实测容器 `ed2afe10622f...` / 匿名卷 `23bd77af5c76...` 与中途调试容器）均已执行 `docker rm --force --volumes <containerId>`；
- 逐一执行 `docker container inspect` 与 `docker volume inspect` 核验：**0 残留容器、0 残留匿名卷**（未触碰宿主机任何既有无关容器与持久卷）。

## 未覆盖边界（交由 PR / `main` CI 补齐）

- 依赖仓外生产归档闭包安装器的全套动态数据库门与浏览器 Playwright E2E 回归将在 PR CI 及合并后 `main` CI 中完整执行；
- 本机验证未触碰腾讯云生产服务器（`jgzg-prod`）、生产数据库或 COS 私有桶。
