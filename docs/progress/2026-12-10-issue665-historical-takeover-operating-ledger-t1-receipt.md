# 2026-12-10 T1 验证回执：历史合同接管完整进入项目经营账、自动启账、看板 V2 指标与受控历史补账（Issue #665 / #666 / #667 / #668 / #669）

- **关联需求与候选基线**：
  - GitHub Issue：`#665`（总议题）、`#666`（项目经营账自动启账）、`#667`（历史合同接管期初已付全口径入账与红线隔离）、`#668`（项目经营看板 V2 指标与全量在执行合同钻取）、`#669`（受控幂等历史补账脚本与 PG16 端到端验证）
  - 关联 PR 与后续 Issue：PR `#683`（`feat/665-historical-contract-operating-ledger` -> `main`）、`#682`（既有 `#626` 简易对上与 Migration `#248` 触发器冲突独立跟踪）
  - 开发分支：`feat/665-historical-contract-operating-ledger`（基线 `origin/main` `9e202775a`）
  - 候选提交链：
    - `62ed34278`：`feat(takeover,project): auto-activate project operating ledger and book simple takeover opening payments (#666, #667)`
    - `3520e7358`：`fix(takeover,project): harden operating activation coverage, settlement date guard, and ledger filter (#666, #667)`
    - `868b8e999`：`feat(project-operating): expose V2 contract totals and full active contracts drilldown (#668)`
    - `008790a35`：`feat(ops): add controlled historical takeover operating backfill script and PG16 E2E suite (#669)`
    - `033d29fec`：`docs(progress): add T1 verification receipt for #665 historical takeover operating ledger`
    - `6b2b87805`：`fix(test): rename issue #665 PG16 opt-in env var to ISSUE665_OPERATING_LEDGER_PG16_RUN`（对齐仓库 `issue*.pg.spec.ts` 的 `ISSUE<NNN>_*_RUN` 命名规范，通过 CI 动态门禁契约校验）
  - 变更分档：**T1（资金与不可逆）**
  - 数据库 Schema / 迁移：**零改动**（`services/api/prisma/schema.prisma` 与 `services/api/prisma/migrations/` 均未修改，保持迁移基线 `380`）

- **业务规则 Q1–Q8 与红线核验**：
  - **Q1**：历史合同接管复核归档即时进入项目经营账（合同承诺、期初结算、期初已付/预付余额）。
  - **Q2**：项目同时具备唯一施工企业与覆盖至未来的连续参与公司区间时自动写入最早合法 `operatingLedgerEffectiveDate`；半开区间 `[effectiveFrom, endedAt)` 合并对齐数据库 `hasProjectParticipatingCompanyCoverage`，对 `affiliate_assignment` / `participating_company` 触发采用 `SAVEPOINT` 仅缓释 PG `23514` 历史事实未覆盖冲突，严格尊重 `Project_reject_initial_operating_ledger` 与 `Project_activate_operating_ledger` 触发器。
  - **Q3（资金红线）**：接管前 `historicalPaid` 仅冲减期初应付（`payable_decrease`），超付部分留存 `ContractTakeoverBalanceAccount(balanceType='historical_advance')` 不提前入成本；**绝不产生任何 `*_funds_decrease` 影响分录、绝不扣减 `availableFunds`**（由单测、PG16 实测与补账脚本红线守卫三重校验）。
  - **Q4**：项目经营看板 V2 指标（`effectiveContractAmountYuan` / `knownEffectiveContractAmountYuan` / `unknownContractCount`、`effectiveSettlementAmountCents`、`已入账经营事实` V2 金额）与全量在执行合同钻取（包含 `0` 结算/`0` 付款合同、无固定总价标识、预付余额提示与通用期初入成本提示），前后端 DTO 100% 一致，严格遵守 TDesign 与 `--jg-*` token 规范，RPC-first 读取 `jg_list_contract_signed_changes_v1` 兼容受限角色 `jiangkong_runtime`。
  - **Q5**：下游通用类（`other`/`generic`）历史合同 `historicalPaid > 0` 直接确认为 `confirmed_cost`（`other_project_cost`），零应付、零现金扣减。
  - **Q6**：下游 `inside` + `outside` 合并计入项目下游合同额/成本/未付；`upward`（含 `signingSubjectType='upward'` 与生产合法 `takeoverLevel='NONE'` + `isHistoricalUpwardDraft` 历史对上接管）单列 `对上·内部往来（isInternalUpward: true）`，计入内部应收并严格排除于项目下游合同额、成本与未付之外，严禁将我方参与公司入档为下游 `BusinessParty`。
  - **Q7**：受控历史补账脚本 `services/api/src/scripts/backfill-historical-takeover-operating-ledger.ts` 默认 `--dry-run`（严格只读、零写入、报销单预览过滤 `voidedAt: null`）；显式 `--apply` 按项目在单事务内执行自动启账、补绑缺失 `party_b.businessPartyVersionId`（严格保留原 `snapshot` 名称与金额/日期）、全适配器幂等重放、写 `AuditLog`，提交后强制执行 `OperatingSourceReplayService.compareProject` 并断言 `differenceCount === 0`。
  - **Q8（隔离红线）**：`OfflinePaidBackfill` 与 `AffiliateBusinessLedgerPanel` 重复校验零修改。

- **本地门禁与实测结果（全部通过）**：
  - **API 定向 Jest（10 suites）**：**10/10 PASS，199/199 tests**
    - 命令：`pnpm --filter @jiangkong/api test -- --runTestsByPath src/project/project-operating-activation.spec.ts src/project/project-affiliate-management.spec.ts src/project/project-operating-profile.service.spec.ts src/project/project-operating-drilldown.spec.ts src/project/project.service.spec.ts src/settlement/settlement-operating-source.adapter.spec.ts src/contract-takeover/contract-takeover-operating-source.adapter.spec.ts src/contract-takeover/contract-simple-takeover.service.spec.ts src/contract-ledger/contract-relationship-ledger.service.spec.ts src/scripts/backfill-historical-takeover-operating-ledger.spec.ts`
  - **API 静态检查与构建**：
    - `pnpm --filter @jiangkong/api typecheck`：**PASS（0 errors）**
    - `pnpm --filter @jiangkong/api lint`：**PASS（0 errors）**
    - `pnpm --filter @jiangkong/api build` + `node services/api/dist/scripts/backfill-historical-takeover-operating-ledger.js --help`：**PASS**
  - **Web Admin 测试与治理门禁**：
    - `pnpm --filter @jiangkong/web-admin test -- src/pages/projects/project-operating.config.test.ts src/pages/projects/project-operating-overview.structure.test.ts`：**2/2 PASS，43/43 tests**（全目录 `src/pages/projects/` **21/21 PASS，190/190 tests**）
    - `pnpm --filter @jiangkong/web-admin typecheck`：**PASS（0 errors）**
    - `pnpm --filter @jiangkong/web-admin lint`：**PASS（0 errors）**
    - `pnpm --filter @jiangkong/web-admin check:ui`：**PASS**
  - **真实隔离 PostgreSQL 16 集成套件（4/4 PASS，全部一次性容器与匿名卷已 `docker rm --force --volumes` 并二次校验清除，零残留）**：
    1. `src/database/issue665-historical-takeover-operating-ledger.pg.spec.ts`（显式开关 `ISSUE665_OPERATING_LEDGER_PG16_RUN=1`，`postgres:16` `sha256:ce811508...`，全量迁移触发器 + 受限非超级用户 `jiangkong_runtime` + Migration `#380`）：默认单测守卫 **1 passed / 5 skipped**；隔离 PG16 复跑 **6/6 PASS**（`runId=ab40edd8-db67-4919-815f-5f769914cc6e`，覆盖触发器自动启账、下游 5 态矩阵含 2025 历史签约日、通用历史已付直进成本、对上历史接管内部应收与下游隔离、模拟 `jgzg-prod` `--dry-run` → `--apply` → 二次 `--apply` 严格幂等 + `compareProject` 0 差异，`cleanupVerified: true`）
    2. `src/contract-takeover/contract-simple-takeover.e2e.pg.spec.ts`（`pnpm verify:contract-simple-takeover:local`）：**6/6 PASS**（`SIMPLE_TAKEOVER_RECEIPT status=PASSED`）
    3. `src/database/issue418-contract-drilldown.pg.spec.ts`（TLS + `jg_task01_owner` 有序库）：**1/1 PASS**（`ISSUE418_DRILLDOWN_PG16_RECEIPT`, `cleanupVerified: true`）
    4. `src/database/project-operating-profile-db.spec.ts`（Profile + POL-284 参与公司连续覆盖）：**32/32 PASS**（`PROFILE_DB_PG16_RECEIPT`, `cleanupVerified: true`）
  - **CI 编排契约、清理保护与语言/错误门禁（基于 `6b2b87805` 实测）**：
    - `pnpm test:ci-orchestration`：**PASS（266/266 tests）**
    - `node --test services/api/scripts/business-zeroing-tool.test.cjs`：**PASS（74/74 tests）**
    - `node scripts/check-business-language.mjs` + `node services/api/scripts/check-business-errors.self-test.cjs` + `pnpm --filter @jiangkong/api check:business-errors`：**PASS（1123 files，136 sentinels）**
  - **变更分档校验**：`pnpm verify:verification-tier:local` 自动计算为 **`T1`**。

- **未覆盖边界与后续事项**：
  1. **既有 `#626` 与线上 Migration `#248` 触发器冲突（已另开独立 Issue `#682` 跟踪）**：在真实完整迁移 PG16 上暴露出既往 `#626`（`028699ced`）中 `ContractSimpleTakeoverService.approveReview` 对简易接管 `upward` 直接写 `ContractVersion(signingSubjectType='upward', status='effective')` 会被线上已生效的 `20261110090000_contract_generated_archive_version_transition_v1` 触发器以 `PG 23514`（`生成合同必须由本轮待归档状态生效`）拒绝；本单保持零迁移方案，场景 4 与读侧/钻取/补账均已验证生产合法的对上历史接管（`takeoverLevel='NONE'` + `isHistoricalUpwardDraft`），`#626` 简易对上归档适配留待独立 Issue `#682` 专项修复。
  2. **生产发布与受控补账待第二步确认**：本次仅完成代码推送、GitHub CI 全绿验证与合入 `main`；未触碰 `jgzg-prod` 生产主机/数据库/COS，生产发版及 `backfill-historical-takeover-operating-ledger` `--dry-run` / `--apply` 执行待所有者进入第二步确认后再按单人极简运维手册推进。
