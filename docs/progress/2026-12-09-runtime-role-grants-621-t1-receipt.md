# 2026-12-09 T1 验证回执：补齐 jiangkong_runtime 最小权限迁移与自动防复发巡检（Issue #621 / Migration #380）

- **关联需求与分支**：
  - GitHub Issue `#621`
  - 开发分支：`fix/621-runtime-role-grants`（隔离临时工作树 `.worktrees/task-621-618`）
  - 变更分档：**T1（资金与不可逆）**
- **变更范围**：
  1. **数据库幂等最小权限迁移 `#380`**（`services/api/prisma/migrations/20261209230000_runtime_role_missing_function_and_archive_grants/migration.sql`）：
     - 以 `IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime')` 守卫并校核非超级用户身份，幂等补齐 **32 个** 由普通 `PrismaService` 直接调用的业务 SQL 函数执行权限（含普通合同生效税率 3 项、已签补充协议 4 项、合同完工确认与成本入账 6 项、已签线下结算与附件下载/台账 9 项、公司间往来纠偏与 `SECURITY INVOKER` 依赖函数 5 项、资金余额通知锁 1 项、以及 356→360 窗口曾手工补授的 4 项 POL 草稿受控删除函数）；
     - 补齐 `public."ContractArchiveEvidenceFile"` 对 `jiangkong_runtime` 的最小表级 `SELECT, INSERT` 权限（修复原有列级 `SELECT` 遗漏 `createdAt` 导致 `FileService.archiveDownloadGeneration` 报 `42501 permission denied for table ContractArchiveEvidenceFile`），严格不授予 `UPDATE`/`DELETE`/`TRUNCATE`；同步向 `jiangkong_backup_reader` 授予 `SELECT`；
     - 逐一核实调用方与安全红线后，**明确排除**独立隔离通道函数（`jg_issue_contract_direct_upward_intent_v2`、`jg_execute_contract_direct_upward_v2`、`jg_execute_contract_direct_archive_outside_v1`、`jg_publish_contract_preview_pointer_v1`[`jg_c259_doc_worker`]、`jg_create_project_scope_initial_contract_version_v1` / `jg_touch_project_scope_legacy_review_v1`[`project_business_scope_runtime`]、`jg_company_transfer_ordinary_payout_checkpoints`[`finance_runtime_*`]、`jg_project_owner_settlement_voucher_bound`），且严禁向 `PUBLIC` 授权或授予 `WITH GRANT OPTION`，不触碰任何密钥表与见证表；
     - 同步推进 5 份迁移基线与动态门禁清单至 `380`（`796cc68cfc27e1592e7f830d0d2745ebf3df7ac7bcac64ccfee1e49e5c36b4fd`）。
  2. **双层自动防复发机制**：
     - 共享契约扫描器 `services/api/prisma/runtime-role-function-contract.cjs` + 常驻 Jest 单测 `services/api/src/database/runtime-role-privilege-contract.spec.ts`：自动扫描 `services/api/src/` 全部通过 Prisma Raw SQL 直接调用的自定义 SQL 函数（当前覆盖 101 项），若未来新增迁移撤回 `PUBLIC` 后漏授 `jiangkong_runtime` 则 CI 直接阻断；
     - 真实隔离 PostgreSQL 16 验证脚本 `services/api/prisma/run-runtime-role-grants-local.cjs` 并接入 `.github/workflows/ci.yml` 的 `postgresql16-core-gate`：每次 Prisma 变更或合入 `main` 自动以非超级用户 `jiangkong_runtime` 演练验证权限边界、幂等性与真实调用。
- **本地门禁与实测结果**：
  - `pnpm check:migration-baseline`：**clean**（380 / `20261209230000_runtime_role_missing_function_and_archive_grants`）；
  - `pnpm test:ci-orchestration`：**266/266 通过**；
  - `pnpm --filter @jiangkong/api typecheck`、`lint`、`build`：**全部通过**；
  - `pnpm --filter @jiangkong/api exec jest --config jest.runtime.config.cjs --runTestsByPath src/database/runtime-role-privilege-contract.spec.ts`：**5/5 通过**（101 个直调函数 0 漏授）；
  - `services/api/scripts/business-zeroing-tool.test.cjs`：**74/74 通过**；
  - `pnpm inspect:release-manifests --skip-build`：**10/10 ready**（879 路由 / 777 封装 / 446 页面动作 / 0 阻塞 / POL-21 15/15 / POL-23 ready）；
  - `pnpm verify:docker-cleanup:local`：**58/58 通过**（含新增 `run-runtime-role-grants-local.cjs`，`leakedVolumes: 0`）；
  - **真实隔离 PostgreSQL 16 受限角色演练**（`node services/api/prisma/run-runtime-role-grants-local.cjs`，`postgres:16` / `sha256:ce81150802644ddfac1db4da9e63be6f2a3818aa6ee98a7a28838aeea65dc37a`）：
    - 迁移前准确复现线上 `42501` 拒绝（普通合同税率、已签补充协议、`ContractArchiveEvidenceFile.createdAt`）；
    - 以 `jiangkong` 连续执行迁移 `#380` 两次验证幂等通过；
    - 以非超级用户 `jiangkong_runtime`（`rolsuper = false`）实测通过 32 项函数目录校验、`ContractArchiveEvidenceFile` 仅 `SELECT/INSERT` 且 `DELETE` 被 `42501` 拒绝、8 项隔离红线函数 + 8 张密钥/见证表全部保持 `false`/拒绝、34 项全链路实调零 `permission denied`；
    - `cleanupVerified: true`（一次性容器及匿名卷全部清除，零残留）。
- **未覆盖边界**：
  - 本地 macOS 环境下 `scripts/ops/deploy-disconnect-test.py` 的 `SIGHUP` 断连子测试受 macOS 后台进程信号屏蔽机制影响需由 GitHub Ubuntu CI 覆盖；
  - 云端 GitHub CI 全量流水线与腾讯云生产库 `jgzg-prod` 同机隔离演练待获所有者确认推送、合并 PR 并执行发布窗口时完成。
