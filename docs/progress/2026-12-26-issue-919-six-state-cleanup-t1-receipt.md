# 六态复核显式状态机收敛、僵尸代码清理与项目经营账触发器修复（Issue #919 T1 验证回执）

- 日期：2026-12-26
- 分支：`feat/issue-919-six-state-cleanup-and-project-triggers`
- 代码基线：`origin/main` @ `f3c16aeed`（`f3c16aeed8845ce362de204ed785b2327b955944`）
- 代码候选 SHA：`158382b05`（`158382b054c9d016bd20407e14b8f74a1d1dc737`，44 files changed, +2820/-722；本回执文件以独立文档提交追加）
- 验证分档：`T1`（触及数据库迁移 `#424`、封缄上行闭包校验链、资金账户/对外出借/合同/费用/采购状态机与前端项目台账筛选器）
- 关联 Issues：Closes #919（Part of #915）

## 业务与安全目标

围绕全应用隐式状态机治理路线（#915）收官专项（#919），完成三项高确定性治理，全面收口多表六态复核状态流转、清理已不可达的死代码与幻象状态分支，并修复生产触发器中 `ProjectOwnerContract` 漏判有效合同及 `Project` 接管日期缺省守卫：

1. **共享六态复核显式流转表收敛（11 个资金/出借后端服务）**：
   - 新增纯叶子状态机模块 `services/api/src/common/six-state-review-lifecycle.ts`（及单测 `.spec.ts`），集中定义 `draft | pending_review | confirmed | returned | cancelled | reversed` 6 个状态与 `confirm | return | withdraw | save_draft | resubmit | cancel | reverse` 7 个动作的精确合法流转矩阵（`SIX_STATE_REVIEW_TRANSITIONS`）、统一 `409 ConflictException` 守卫（`sixStateReviewStateAfterAction`）、退回字段清空常量（`CLEARED_SIX_STATE_RETURN_FIELDS`）与运行时类型守卫（`isSixStateReviewStatus`）。
   - 8 个 `fund-account` 服务（`offline-paid-backfill`、`fund-account-cash-return`、`fund-account-advance`、`non-operating-income`、`company-pool-receipt`、`contract-legacy-debt-offset`、`principal-repayment-backfill`、`bank-fee`）与 3 个 `outbound-loan` 服务（`outbound-loan` 回填模式、`outbound-loan-repayment`、`loan-bilateral-offset`）全部接入该共享显式流转表；严格保持既有幂等重放先于状态守卫、`reversedAt !== null` 双重校验、`bank-fee` 附带自动确认、全部精确中文 409 提示语，以及 `outbound-loan` 审批模式零改动；`offline-paid-backfill` 抽离显式校验器 `resolveOfflineBackfillLoanOffsetState(...)` 与数据库 CHECK 约束完全一致；`outbound-loan` 升级 `OutboundLoanSixState` 并保留 `@deprecated` 五态别名向下兼容。
2. **安全死代码与不可达幻象状态清理（Tier 2 最小面）**：
   - 删除零业务引用的僵尸类 `ContractStatusService`（`.ts` / `.spec.ts`）、移出 `ContractModule` 声明并同步收紧 `check-business-errors.cjs` 允许清单（135 -> 134）。
   - 移除 `ProjectExpenseRequest.payment_blocked` 不可达写入/财务确认分支与 `ProjectUpstreamAndExpenseTab.vue` 下拉筛选项，保留响应结构字段（`summary.paymentBlocked = 0`）与历史只读行展示标签；Tier 0（`me.service*`、`home.config.test.ts`）与 Tier 1（DB CHECK、触发器、动态门基线）零触碰。
   - 移除 `ActualPurchaseBatch.voided` 在 TypeScript 业务服务层（`actual-purchase`、`expense-claim`、`general-procurement`、`spot-procurement`）的死守卫与无效过滤条件，保留 `CLAIMABLE_BATCH_STATUSES` 白名单守卫、数据库约束及财务报表读取零触碰。
3. **数据库迁移 `#424`（Option A 零新增触发器方案）**：
   - `services/api/prisma/migrations/20261225030000_project_owner_contract_trigger_and_takeover_guard/migration.sql`（SHA256 `3dd9e39265aa39245c83ada1f981b237b262892cb7fd48e4cdbef6b6dd96256f`）：
     - 通过 `CREATE OR REPLACE FUNCTION public."activateProjectOperatingLedger"()` 仅修复 2 处 `ProjectOwnerContract` 谓词，由历史上漏判新状态机的 `status = 'confirmed'` 修正为 `status = 'effective' AND "voidedAt" IS NULL`（`prosrc` SHA-256 `4998c32d...` -> `d68cc71c...`，完整保留 `pg_proc` 元数据与 `public."Project"` 上精确 2 个非内部触发器，避免任何封缄表触发器数量漂移）。
     - 幂等补充 `Project_takeover_completed_date_check` CHECK 约束（`"takeoverStatus" <> 'takeover_completed' OR "takeoverCompletedDate" IS NOT NULL`），在数据库内核层阻断“已接管却无接管完成日期”的非法写入（`ERRCODE 23514`）。
     - 内置条件幂等 `$closure_patch$`，在存在活跃 `protocolVersion = 2` 封缄闭包记录时将 3 个上行归档校验函数（`jg_require_contract_direct_upward_source_v2()` `32b67722...` -> `61561ef1...`、`jg_upward_archive_catalog_projection_v2()` `a54e913f...` -> `a709c84e...`、`jg_upward_direct_archive_admission_v1()` `82789543...` -> `0fc58c44...`）精确推进至 `#424` 合法后继指纹，并同步登记后端运行时双引脚（`OWNER_CONTRACT_TRIGGER_UPWARD_PROJECTION_SHA256`、`OWNER_CONTRACT_TRIGGER_UPWARD_ADMISSION_SHA256`）。
     - 同步登记迁移基线 `#424` 与动态门清单（`database-dynamic-gate-manifest.json`、`dynamic-gate-353.cjs`、`run-database-dynamic-gate-local.cjs`、`local-staged-tail-qualification.cjs` `CANDIDATE424=40bdef6cf79f37288279d2a8c90830bafe0e4009d497433032f84624951001e2`、`scripts/lib/pol21-cross-domain-acceptance.mjs`）及真实 PG16 集成测试 `issue919-project-operating-triggers.pg.spec.ts`。

## 5 组线性提交摘要（基于 `origin/main` `f3c16aeed`）

1. **共享六态复核显式流转表**（`6f220443c`，2 files, +212）
   - `services/api/src/common/six-state-review-lifecycle.ts`、`services/api/src/common/six-state-review-lifecycle.spec.ts`。
2. **8 个 `fund-account` 服务接入六态显式状态机**（`ac829a09a`，9 files, +797/-443）
   - `offline-paid-backfill.service.ts` + `.spec.ts`、`fund-account-cash-return.service.ts`、`fund-account-advance.service.ts`、`non-operating-income.service.ts`、`company-pool-receipt.service.ts`、`contract-legacy-debt-offset.service.ts`、`principal-repayment-backfill.service.ts`、`bank-fee.service.ts`。
3. **3 个 `outbound-loan` 服务接入六态显式状态机**（`2680d3cba`，7 files, +591/-164）
   - `outbound-loan.service.ts`（仅回填模式）、`outbound-loan-repayment.service.ts`、`loan-bilateral-offset.service.ts`、`outbound-loan.dto.ts`、`outbound-loan-policy.ts`、`loan-bilateral-offset.dto.ts`、`outbound-loan-wave3-dual-track-withdraw-draft.spec.ts`。
4. **死代码与不可达分支清理（API + Web）**（`968c9a0a8`，16 files, +17/-101）
   - 删除 `contract-status.service.ts/.spec.ts` 并更新 `contract.module.ts` 与 `check-business-errors.cjs`；清理 `project-expense.service.ts`（+ 2 个单测）与 `ProjectUpstreamAndExpenseTab.vue` 中 `payment_blocked` 不可达分支；清理 7 个采购/报销服务与 1 个单测中的 `ActualPurchaseBatch.voided` 死分支。
5. **迁移 `#424`（Option A）、封缄闭包后继引脚与 PG16 集成测试**（`158382b05`，10 files, +1203/-14）
   - `migrations/20261225030000_project_owner_contract_trigger_and_takeover_guard/migration.sql`、`contract-upward-direct-source-pins.ts`、`contract-upward-archive-catalog.ts`、`contract-upward-direct-archive-native.ts`、5 个迁移基线/动态门/POL-21 文件、`src/database/issue919-project-operating-triggers.pg.spec.ts`。

## 验证命令与实测结果（代码候选 `158382b05`）

| 类别 | 命令 | 结果 | 统计 / 证据 |
| --- | --- | --- | --- |
| 变更分档 | `pnpm verify:verification-tier:local` | PASS（自动计算 `T1`） | 42 个修改/新增文件（总 diff 含 2 个删除文件共 44 文件；触发原因：迁移 `#424` 及合同/资金/费用/采购路径） |
| 新增 PG 套件默认跳过检查 | `pnpm --filter @jiangkong/api exec jest --runInBand src/database/issue919-project-operating-triggers.pg.spec.ts` | PASS | **1/1 套件通过（2 个静态契约与 `CANDIDATE424` 用例通过，5 个 PG16 用例无环境变量时按设计跳过，0 failed）**，0.316s |
| 后端受影响与邻近领域 Jest（13 域） | `pnpm --filter @jiangkong/api exec jest --runInBand --testPathPattern='src/(common\|fund-account\|outbound-loan\|loan-ledger\|contract\|project-expense\|actual-purchase\|expense-claim\|general-procurement\|spot-procurement\|finance-reports\|project\|me)/' --testPathIgnorePatterns='\.pg(\.diagnostic)?\.spec\.ts$'` | PASS | **259/259 激活套件通过（3829/3829 passed，1 套件/3 用例按设计跳过，0 failed）**，54.972s |
| API 静态、构建与业务错误检查 | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck && lint && build && check:business-errors` | PASS | 0 errors；英文业务错误扫描 1296 个生产 TS 文件，精确允许 134 处内部英文哨兵 |
| Web 受影响单测与静态/UI/构建 | `pnpm --filter @jiangkong/web-admin exec vitest run src/pages/projects/ src/pages/home/home.config.test.ts src/lib/ledger-plain-text.test.ts` + `typecheck && lint && check:ui && build` | PASS | Vitest **36/36 文件、306/306 passed**；`check:ui` 342 文件 0 违规；`vue-tsc` / `eslint` / `vite build` 0 errors（14.61s） |
| 迁移基线检查 | `pnpm check:migration-baseline` | PASS | `status: "clean"`, `expectedDirectoryCount: 424`, `drift: []`, 终端校验和 `3dd9e392...` |
| 业务归零工具（Node 22.24.0） | `PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH" node --test services/api/scripts/business-zeroing-tool.test.cjs` | PASS | **75/75 passed（0 failed）**，3.59s |
| CI 编排与动态门测试 | `pnpm test:ci-orchestration` | PASS | **293/293 passed（0 failed）**，含迁移基线与动态门脚本测试 |
| 架构边界与业务语言 | `pnpm check:architecture-boundaries && pnpm check:business-language` | PASS | 1928 生产文件，0 新增违规（顺带消除 1 项历史记录）；业务语言与制品泄漏检查通过 |
| 全站发布清单 | `pnpm inspect:release-manifests --skip-build` | PASS | 1167 路由 / 1058 wrappers / 1144 bindings / 738 动作 / 0 blockers / POL-21 15/15 / POL-23 ready |
| 真实隔离 PG 16（`#919` + 封缄表验证） | 本地一次性 `postgres:16` 容器（`jiangkong-issue919-t1-3b25c29a` / `afdb37f1fb75`，PG `16.16`）执行 `createCiDynamicMigrationFixture`（`CANDIDATE424` 实时资格核验）+ 尾迁移部署至 `#424` 原样 SQL + `ISSUE919_PG16_OWNER_DATABASE_URL=... jest --runInBand src/database/issue919-project-operating-triggers.pg.spec.ts` + `SELF_OPERATED_MIGRATION_406_PG16_RUN=1 jest --runInBand src/database/self-operated-general-contractor-migration-406.pg.spec.ts -t "preserves the 8 sealed tables"` | PASS | ① **`issue919-project-operating-triggers.pg.spec.ts` 7/7 passed（0.488s）**：验证 `STAGED_CANDIDATE424_QUALIFICATION`、Option A 零新触发器与 `prosrc` SHA-256、PG16 下 `Project` 精确 2 个触发器及 `pg_proc` 元数据无漂移、`migration.sql` 双次重跑幂等、`activateProjectOperatingLedger()` 精确识别 `status = 'effective' AND "voidedAt" IS NULL`（含 `effectiveFrom` 守卫、`constructionEnterpriseLockedAt` 锁定及 `affiliateAssignment` 一致性）且忽略已作废与 `pending_confirm` 合同、`Project_takeover_completed_date_check` 阻断空日期写入（`23514`）并放行非空日期、3 函数 `$closure_patch$` 完整推进 `20261206 -> 424` 且双次重跑幂等；② **`self-operated-general-contractor-migration-406.pg.spec.ts` 封缄 8 表验证 1/1 passed（0.216s）**：确认 8 张封缄表触发器闭包完整（`Project` 维持精确 2 触发器）、`PUBLIC` 执行权限撤销有效；③ `docker rm --force --volumes afdb37f1fb75` 强制清理容器及独占匿名卷 `24f6521b...` 并二次 `inspect` 核验 0 残留 |

## 回滚兼容性与未覆盖边界

1. **回滚安全性**：迁移 `#424` 仅执行 `CREATE OR REPLACE FUNCTION`（精确修正 2 行谓词）、幂等追加 `Project_takeover_completed_date_check` 约束与条件幂等封缄闭包引脚推进，零破坏性 DDL、零新增/删除任何表或触发器、零修改历史业务数据；若发布后需回滚应用代码至 `#919` 前版本，数据库结构与触发器保持前向兼容，且所有 11 个六态服务的接口契约、幂等重放与中文报错保持 100% 等价。
2. **未覆盖边界与后续盯绿**：本地 PG16 验证聚焦迁移 `#424` 与 8 张封缄表触发器闭包，完整数据库动态门矩阵（含多切片并发门）与 GitHub Actions `Verify change verification tier` / `Secret Scan` 门禁将在获所有者确认推送并提 PR 后由远端 CI 补齐；合并入 `main` 后按 `AGENTS.md` 持续盯绿至全门禁通过。
3. **尚未推送与提 PR**：按 `AGENTS.md` 规范，分支停留在本地等待所有者确认后再推送远端、创建 PR（`验证分档: T1`、`Closes #919`、`Part of #915`），且不改动 `PROGRESS.md`。
4. **本地 Docker 基线注记**：本机既有历史停止容器 `7081dc82fff8`（`jgzg-ui-audit-pg16-20261206`，创建于 2 周前）按 `docs/runbooks/local-development-docker-cleanup.md` 未触碰；本次全部新建临时容器及匿名卷均已按精确 ID 强制移除并核验 0 残留。
