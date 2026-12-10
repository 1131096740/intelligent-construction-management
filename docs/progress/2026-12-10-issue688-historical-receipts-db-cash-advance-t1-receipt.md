# 2026-12-10 T1 验证回执：现金回流与垫资/借款历史补录、接管日三态防错、冲销保护及 #665 接管联动修复（Issue #688 / Migration #385）

- **关联需求与分支**：
  - GitHub Issue `#688`（Epic `#687` 第 1 批 `[1/3]` 数据库地基与后端）
  - 开发分支：`feat/688-historical-receipts-db-cash-advance`（基线已同步最新 `origin/main` `6d347cb1b`，含 `#665/#683/#657/#662/#658/#672/#673/#699/#700/#701/#702/#703`）
  - 已验证代码候选 SHA：`7a8bd253b385f58c02c4aa208ffe2f800591206c`（`worktreeClean: true`）
  - 变更分档：**T1（资金与不可逆）**
- **变更范围**：
  1. **正式规格固化**：
     - 新增 `docs/specs/2026-12-10-historical-receipts-backfill-and-non-operating-income.md`，完整固化 `#687` 全部业务规则（含现金回流/垫资历史补录、接管日三态防错与重提锁口径、冲销跨 `correction` 拦截、营业外收入单公司分账「记法 B」、4 项边界确认与 12 项 P0 红线）。
  2. **数据库迁移 `#385` 与动态门禁同步**：
     - 新增纯增量迁移 `services/api/prisma/migrations/20261210160000_historical_receipts_and_non_operating_income/migration.sql`（SHA-256 `d0dd255c2d8b301457fba2640a8b7f85cb972c25446a4864a53bc1e76e98c4fa`，`CANDIDATE385` `df23ee132990531b4543a95db71463294fce488c70a10efecadb8b469df113ce`）；
     - 扩展 `ProjectCashReturnRegistration` 与 `RegisteredFundAdvanceReceipt`（`openingTreatment`、`anchorAsOfDate`、`revision`、退回/复核/重提/作废字段、`historicalRepaymentStatus`、`historicalRepaidYuan DECIMAL(24,4)`、以及现金回流 `#665` 挂靠合同互斥约束）；所有存量历史行一律回填为 `post_opening_add`；
     - 同步建表 `NonOperatingIncomeRegistration`（含完整 CHECK、触发器、外键与只增不删约束，避免连续两批各发一次迁移），并在 `services/api/scripts/business-zeroing-policy.cjs` 白名单登记；
     - 新增三态日期锁、冲销跨 `correction` 阻断、`company_owned` 永久不可改不可冲、本金归还扣减 `historicalRepaidYuan` 上限以及 4 张资金凭证表（现金回流/垫资/营业外收入/线下已付补录）独立 `jg_efb_*` 跨表文件防复用触发器，**严格未改动已封存的 `jg_file_business_binding_columns()` 且未在 `FileObject` 上新增触发器**；
     - 显式授予 `jiangkong_runtime` 最小必要权限（新表 `SELECT/INSERT/UPDATE` 无 `DELETE`；`RegisteredFundCompanyOwnedReceipt` 保持无 `UPDATE/DELETE`）与 `jiangkong_backup_reader` 仅 `SELECT`；
     - 同步推进 5 处动态门禁文件（`database-dynamic-gate-manifest.json`、`dynamic-gate-353.cjs`、`local-staged-tail-qualification.cjs`、`run-database-dynamic-gate-local.cjs`、`scripts/lib/pol21-cross-domain-acceptance.mjs`）及 `schema.prisma` 至 `385`。
  3. **后端共享策略、服务与文件鉴权升级**：
     - 新增共享策略 `fund-receipt-opening-policy.ts` 与 `fund-source-batch-occupancy.ts`；
     - 升级 `FundAccountCashReturnService/Controller/Dto`（`/project-cash-returns/*`）与 `FundAccountAdvanceService/Controller/Dto`（`/fund-account-advance-receipts/*`），实现双轨治理、密码二次确认、`pending_review -> return -> resubmit -> confirm` 与 `returned -> cancel` 闭环、列表 `status` + `includeReversed=false` 精确筛选、`resubmit` 目标账户类型双轨权限校验、`company_owned` 早于核对日服务层 409 中文拦截、并发 `40001` 映射 `409 Conflict`、以及 `#665` 合同选项（剔除 Option A 历史对上合同与桥接补充协议载体，合入已生效 `affiliate` 合同并带未结算历史垫付预警）；
     - 升级 `FundPrincipalReturnService`（`finance_accountant` 只读列表、`historicalRepaidYuan` 扣减上限与排除 `full`/`pending_review`）、`FundAccountService`（修复 `canRegisterAdvance` 非保管人漏判）、`file-business-binding.ts` 与 `file.service.ts`（4 表跨表互斥绑定及垫资/营业外收入私有下载鉴权）；
     - 同步更新全站发布清单（`nest-business-routes.json`、`route-usage.registry.json`、`web-page-actions.json`、`contract-workbench-capability-matrix.md`）。
- **本地单测、类型、静态守卫与发布清单核验（基于 `7a8bd253b`）**：
  - `pnpm --filter @jiangkong/api build`：**通过**；
  - `NODE_OPTIONS="--max-old-space-size=4096" pnpm --filter @jiangkong/api typecheck`：**通过**（4GB 内存预算内 0 错误）；
  - `pnpm --filter @jiangkong/api lint`：**通过**（0 errors, 0 warnings）；
  - `pnpm --filter @jiangkong/api check:business-errors`：**通过**（扫描 1126 个生产 TypeScript 文件）；
  - `pnpm check:business-language`：**通过**；
  - 定向 Jest（`src/fund-account/`、`file.service.spec.ts`、`file-business-binding.spec.ts`、`file-binding-manifest.spec.ts`、`unified-file-business-binding-guard.spec.ts`、`runtime-role-privilege-contract.spec.ts`、`spot-procurement-core-schema.spec.ts`、`duty-notification-outbox-migration-383.spec.ts`、`operational-write-freeze/`、`draft-retention.service.spec.ts` 及 `#661` Wave 2A 套件 `wave2a-auth-context-and-batch-rbac.spec.ts`、`wave2a-me-and-n-plus-1-query-counts.spec.ts`）：**33/33 套件、586/586 用例通过**；
  - 零化与动态门禁测试（`node --test services/api/scripts/business-zeroing-tool.test.cjs services/api/prisma/run-database-dynamic-gate-local.test.cjs services/api/prisma/generate-database-migration-baseline.test.cjs`）：**178/178 通过**；
  - 迁移基线与 CI 编排（`pnpm check:migration-baseline` + `pnpm test:ci-orchestration`）：**`expectedDirectoryCount: 385, drift: []` / 266/266 通过**；
  - 全站发布清单（`pnpm inspect:release-manifests --skip-build`）：**11/11 READY/PASS**（868 路由，0 unclassified，770 封装 / 855 绑定，448 页面动作 / 0 阻塞，POL-21 15/15，POL-23 ready）；
  - 变更分档校验（`pnpm verify:verification-tier:local`）：**T1 匹配**。
- **真实隔离 PostgreSQL 16 T1 验收（一次性容器 + 非超管 `jiangkong_runtime` 角色）**：
  - 执行命令：`node services/api/prisma/run-issue688-historical-receipts-local.cjs`；
  - 环境：`postgres:16`（`sha256:ce81150802644ddfac1db4da9e63be6f2a3818aa6ee98a7a28838aeea65dc37a`），按 `docs/runbooks/local-development-docker-cleanup.md` 仅绑定 `127.0.0.1`，先回放至迁移 `#384`、预置 `jiangkong_runtime`（`rolsuper = false`）与 `jiangkong_backup_reader` 并写入前序存量测试行，再原样执行迁移 `#385`，最后以受限角色启动真实 NestJS HTTP 应用跑完 7 大场景（总耗时 23.6s，`status: "PASSED"`，`candidateSha: "7a8bd253b385f58c02c4aa208ffe2f800591206c"`，`worktreeClean: true`）；
  - **7 大验收场景全部通过**：
    1. **迁移 `#385`、存量回填与生产角色权限**：385 迁移干净回放；预置旧现金回流/垫资行（即使 `receivedOn < asOfDate`）一律回填 `post_opening_add`；21 项 PG 目录权限断言全过（`jiangkong_runtime` 具备必要写权限且无 `DELETE`、`RegisteredFundCompanyOwnedReceipt` 无 `UPDATE/DELETE`、`jiangkong_backup_reader` 仅 `SELECT`、`PUBLIC` 无权限）；
    2. **`included_in_opening` 跳过余额守恒与三态日期锁**：现金回流与垫资（含 `balanceYuan IS NULL` 的未知余额账户）均不写余额登记、不改余额；HTTP 与直写 SQL `*_date_guard` 双向拦截越界日期；
    3. **跨余额更正（`correction`）冲销保护**：通过真实 HTTP 完成 `POST /fund-accounts/corrections` + `confirm`（同时验证「同日重锚 `2026-12-07 -> 2026-12-07`」与「推进核对日 `2026-12-07 -> 2026-12-09`」），服务层（409）与直写 SQL（`23514`）双端拦截前序 `post_opening_add` 现金回流与垫资冲销；前序 `included_in_opening` 单据仍允许由财务主管无阻断冲销；
    4. **`company_owned` 不可改不可冲与 `pending` 资金池**：HTTP 冲销被 409 拦截、早于核对日的银行入账被服务层 409 中文拦截、直写 SQL `UPDATE` 被触发器 `23514` 拦截、`jiangkong_runtime` 对 `RegisteredFundCompanyOwnedReceipt` 执行 `UPDATE/DELETE` 被 `42501` 拒绝；`company_owned` 与无项目普通垫资均维持 `projectStatus = 'pending'`；
    5. **`historicalRepaidYuan` 扣减上限与并发互斥**：`included_in_opening` 下 `unrepaid`/`partial` 禁选 `unknown`（400）而 `full` 放行；`FundPrincipalReturnService.list()` 向 `finance_accountant` 只读开放（`canApply=false`），排除 `full`/`pending_review`，`partial` 上限严格为 `amountYuan - historicalRepaidYuan`（超额 `600.01 > 600.00` 被 HTTP 与直写 SQL 双端拦截）；有效本金归还阻止冲销；真实并发 `Promise.all([reverse, apply])` 严格互斥，失败侧返回 `409`（零 `500`）；
    6. **双轨治理、密码二次确认、退回重提与 `#665` 合同选项**：完整验证 8 类角色矩阵、`GET /fund-accounts` `canRegisterAdvance` 修复、缺/错密码 400、有效密码 201 + `create_direct_confirm` 审计、`pending_review -> return -> resubmit（保留原 evidenceFileId、拦截 post_opening_add/未来日）-> confirm`、`returned -> cancel`、`status` + `includeReversed=false` 探针，以及 `#665` 合同选项（`our_company` 快照兜底、排除草稿/Option A 历史对上合同/表内与表外桥接补充协议载体、合入 `affiliate` 合同及未结算预警、支持挂靠表外回流关联）；
    7. **4 表跨表文件防复用与私有下载鉴权**：跨 4 张资金凭证表复用同一附件在服务层（409）与直写 SQL `jg_efb_*`（`23505`/`P2002`）双端被拦截；`FileService` 私有下载票据对垫资与营业外收入凭证向授权财务/管理岗位返回 201、向普通员工返回 403；
  - **资源清理**：`cleanupVerified: true`（容器 `ecefa56f3576...` 与匿名卷 `385996e291e6...` 已通过 `docker rm --force --volumes` 删除并核验消失，`docker ps -a --filter "name=jiangkong-issue688"` 为空）。
- **未覆盖边界与分期说明**：
  - `NonOperatingIncomeService/Controller` 营业外收入后端业务、`OperatingProjectionService` 单公司分账「记法 B」投影及 `FundAccountHistoryDetails` 适配属于第 2 批 Issue `#689`（本票仅预置建表与文件鉴权地基）；
  - Web Admin 前端双轨表单、退回重提 UI、营业外收入独立页面及 E2E 测试属于第 3 批 Issue `#690`（`route-usage.registry.json` 已将本批新增 13 条后端路由登记为待 `#690` 接入前端）；
  - 云端 GitHub CI 全量流水线与生产发布窗口待 PR 审阅合入后按单人安全运维规程执行。
