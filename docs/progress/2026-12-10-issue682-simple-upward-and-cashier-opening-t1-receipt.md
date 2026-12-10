# 2026-12-10 T1 验证回执：对上简易历史合同零迁移归档（Issue #682 方案 A）与出纳历史合同期初填报恢复

- **关联需求与候选基线**：
  - GitHub Issue：`#682`（既有 `#626` 对上简易历史合同归档与线上 Migration `#248` 触发器冲突）、关联总单 `#665` / 财务出纳（`finance_staff`）历史合同期初填报权限与短信提醒恢复
  - 开发分支：`fix/682-simple-upward-archive-and-cashier-opening`（基线 `origin/main` `a5fdd9ee6`）
  - 候选代码提交：`cf80ad0ec197d12f63398df08859ab0d262e5bb3`（`fix(takeover,contract,permissions): fix #682 simple upward archival and restore cashier opening-amount confirmation & SMS`，26 files changed）
  - 变更分档：**T1（资金与不可逆）**
  - 数据库 Schema / 迁移：**零改动**（`services/api/prisma/schema.prisma` 与 `services/api/prisma/migrations/` 均 0 字节变更，完全不触碰对上加密封装闭合对象 `jg_require_contract_direct_upward_source_v2`、`jg_generated_upward_seal_version` 与 `ContractVersion_upward_draft_source_check`）

- **核心方案与红线核验**：
  1. **Issue `#682` 方案 A（零迁移对上简易历史合同归档）**：
     - `services/api/src/contract-takeover/contract-simple-takeover.service.ts`：分离逻辑 `isUpwardContract` 与落库 `persistedSigningSubjectType = isUpwardContract ? "our_company" : signingSubjectType`；归档写 `ContractVersion` 时落 `signingSubjectType: "our_company"`、4 项 `affiliate* = null`、`companyEntity*Snapshot` 冻结我方参与公司，并在 `draftData` 冻结 `{ historicalTakeover: true, relationship: "upward", simpleTakeover: ..., historicalUpwardAuthority }`；全部对上业务红线（`DS-YYYY-NNN` 编号、跳过下游 `BusinessParty` 自动入档与 `partyBVersionId`、跳过下游历史预付余额账户与通用合同期初直付）继续按逻辑 `isUpwardContract` 严格执行。
     - `packages/shared-domain/src/contract-relationship.ts`：为 `ContractSigningIdentity` 增补可选 `draftData?: unknown`，在 `our_company -> inside` 分支之前优先识别 `draftData.historicalTakeover === true && draftData.relationship === "upward"`（带有效我方公司主体快照或 `historicalUpwardAuthority`）为 `"upward"`；缺失主体仍保守归为 `"unclassified"`。
     - 三大经营来源适配器（`contract-operating-source.adapter.ts`、`settlement-operating-source.adapter.ts`、`contract-takeover-operating-source.adapter.ts`）均对齐 `isSimpleTakeoverDraft + isHistoricalUpwardDraft`，确保对上历史合同承诺、期初结算与期初已收仅记入内部应收（`exclude_internal`），零下游成本、零应付、零现金扣减。
     - 下游红线守卫全覆盖：`payment-request-common.ts` 与 `payment-request-submission.ts` 全部 4 处提交入口（`settlement`/`signed_settlement`/`contract_due`/`contract_advance`）均选 `draftData: true` 并硬阻断对上发起对外付款；`contract-owner-risk.ts` 将对上历史合同排除于下游总包敞口校验之外；`contract-read.service.ts`、`contract-classification-read.ts`、`contract-relationship-summary.ts`、`contract-relationship-ledger.service.ts` 均正确透传 `draftData` 并由 `historicalUpwardAuthority.affiliate.name` 回显对上甲方（施工企业）。
  2. **出纳（`finance_staff`）历史合同期初填报、首页待办与短信提醒恢复**：
     - `packages/shared-domain/src/permissions.ts:221`：`contract.takeover.finance_facts.confirm` 扩展为 `["finance_staff", "finance_accountant", "finance_director"]`，同步恢复出纳在 `/历史合同接管` 的期初金额填写/确认/退回及首页 `pending_finance` 待办；`L220` `contract.takeover.finance_facts.edit` 保持 `["finance_accountant", "finance_director"]` 不变，守住 `#617` 其他钱账分离边界。
     - `services/api/src/contract-takeover/contract-simple-takeover.service.ts`（`loadFinanceReviewers`）：合并查询项目有效 `finance_accountant` 与 `finance_staff`（覆盖 `userPosition` 与 `projectMember` 并按 `userId` 去重），推送财务核对时会计与出纳均收到短信提醒且不重复推送。
  3. **隔离红线**：`services/api/prisma/`、`OfflinePaidBackfill`、`AffiliateBusinessLedgerPanel` 均为 **0 修改**。

- **本地全量 T1 验证矩阵（全部通过）**：
  - **`@jiangkong/shared-domain`**：`build` + `test`（**39/39 files, 305/305 tests PASS**）+ `typecheck`（0 errors）+ `lint`（0 errors）。
  - **API 定向 Jest（16 suites）**：**16/16 PASS，886/886 tests**
    - 命令：`pnpm --filter @jiangkong/api test -- --runTestsByPath src/contract-takeover/contract-simple-takeover.service.spec.ts src/contract-takeover/contract-takeover.controller.spec.ts src/contract/contract-operating-source.adapter.spec.ts src/settlement/settlement-operating-source.adapter.spec.ts src/contract-takeover/contract-takeover-operating-source.adapter.spec.ts src/payment/payment-request-common.spec.ts src/payment/payment-request.service.spec.ts src/contract/contract-owner-risk.spec.ts src/contract/contract-owner-risk-approval.spec.ts src/contract/contract-read.service.spec.ts src/contract-ledger/contract-relationship-ledger.service.spec.ts src/project/project-operating-drilldown.spec.ts src/project/project.service.spec.ts src/me/me.service.spec.ts src/common/guards/permission.guard.spec.ts src/scripts/backfill-historical-takeover-operating-ledger.spec.ts`
  - **API 静态检查**：`pnpm --filter @jiangkong/api typecheck` **PASS（0 errors）**；`pnpm --filter @jiangkong/api lint` **PASS（0 errors）**。
  - **Web Admin 测试与治理门禁**：
    - Vitest（`business-readonly-access.test.ts`、`contract-takeover.config.test.ts`、`contract-takeover.structure.test.ts`、`project-operating.config.test.ts`、`project-operating-overview.structure.test.ts`）：**5/5 files，94/94 tests PASS**；
    - `pnpm --filter @jiangkong/web-admin typecheck` **PASS**、`lint` **PASS**、`check:ui` **PASS**。
  - **CI 编排与清理安全门禁**：
    - `pnpm test:ci-orchestration`：**266/266 PASS**；
    - `node --test services/api/scripts/business-zeroing-tool.test.cjs`：**74/74 PASS**；
    - `pnpm verify:verification-tier:local`：自动计算为 **`T1`**。
  - **真实隔离 PostgreSQL 16 E2E（2/2 PASS，一次性容器与匿名卷全部销毁并校验 0 残留）**：
    1. `pnpm verify:contract-simple-takeover:local`（`src/contract-takeover/contract-simple-takeover.e2e.pg.spec.ts`）：**6/6 PASS**（`SIMPLE_TAKEOVER_RECEIPT status=PASSED`，覆盖出纳短信/首页待办/HTTP `finance-confirm` 及 `#682` 方案 A 对上归档与隔离校验）。
    2. 全量迁移 PG16 E2E（`src/database/issue665-historical-takeover-operating-ledger.pg.spec.ts`，显式开关 `ISSUE665_OPERATING_LEDGER_PG16_RUN=1`，受限角色 `jiangkong_runtime` + Migration `#380` + 真实启用 `jg_generated_upward_seal_version` 与 `ContractVersion_upward_draft_source_check`）：**7/7 PASS**（含新增场景 6：完整经 `ContractSimpleTakeoverService` 走完对上历史合同建单 → 上传扫描件 → 推送财务与出纳短信 → `finance_staff` 确认期初已结/已收 → 主管复核归档 → 内部应收投影 → 看板钻取 `isInternalUpward: true` → 对外付款 `PaymentRequestService.create` 硬阻断 → `compareProject = 0 diffs`；独立复跑回执 `ISSUE682_PG16_RECEIPT runId=1f2daa28-642d-4f90-ac79-54f833bfaf6b`，`cleanupVerified: true`；对上封装闭合对象 `jg_require_contract_direct_upward_source_v2` / `jg_guard_generated_upward_seal_completion_v1` / `jg_upward_archive_constraint_v2` / 触发器 / CHECK 指纹测试前后严格一致 `b3a06e035076d4f3dda7d2c54215aafbffab1023d67bc0e8661bc5d40afb9543`）。

- **未覆盖边界与待所有者确认事项**：
  1. **生产发布待授权**：本回执仅记录本地提交与 T1 验收，尚未推送远端、合入 `main` 或发布至 `jgzg-prod`；合入并上线后零数据库迁移，现有对上封装闭合与梁昆艳（`finance_staff`）账号均原样生效。
  2. **`JGXM-004` 历史误录对上合同处置与剩余补账**：待所有者拍板处置 `JGXM-004` 上误录为下游表外合同的我方对上合同（`YNHF(海口产业园)[雄程】-材-2026-003`，¥29,150.00）并上线本修复后，再执行 `JGXM-004` 受控补账、更新 `PROGRESS.md` 并收口 `#665` / `#669` / `#682`。
