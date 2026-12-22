# 「其他合同」与「直接付款合同」全链路统一改造（T1 回执）

- 日期：2026-12-22
- 分支：`feat/other-contract-unification`
- 验证分档：`T1`（涉及数据库迁移 `#415`、已签结算与履约完工确认 SQL 守卫、表内/表外/对上合同与历史接管、付款可付额度及经营成本归类）
- 关联活文档：[docs/specs/contracts-and-settlements.md](../specs/contracts-and-settlements.md)

## 业务目标与口径收口

1. **统一合同业务类型**：将原有「通用合同 / 通用结算类合同」收口为 **「其他合同」（`other`，需办理结算，按累计已确认结算发起付款，与材料/设备/劳务/专业分包同权）**；保留 **「直接付款合同」（`general_direct_payment`，不办理结算，按合同约定直接付款）**。
2. **全入口统一选项**：
   - 表内（新签、历史接管）与表外（新签用印、已签补录、历史接管）统一展示 **6 项**（材料采购、设备租赁、劳务分包、专业分包、其他合同、直接付款合同）；
   - 对上（新签用印、已签补录、历史接管）统一展示 **前 5 项**（含其他合同，禁止选直接付款合同），并补齐对上已签补录（`ProjectAffiliateCompanyContract`）的合同类型字段；对上支持办结算看累计，资金仍沿用施工企业拨款/回款路径。
3. **规则与审批对齐**：新签「其他合同」与「直接付款合同」沿用综合部主管首审 6 岗并联；「其他合同」结算入项目经营成本「其他项目成本（`other_project_cost`）」、支持按现行规则办合同预付款、历史接管开放历史已结算与期初结算附件、项目资金计划不强制并入物资主管。
4. **存量平滑兼容（零历史业务行改写）**：不 `UPDATE` 任何已生效历史行；读/校验层坚持 `ContractVersion.settlementMode` 优先（旧表内/历史接管中已按 `direct_payment` 生效的旧通用合同继续作为「直接付款合同」运行，零中断），旧表外 `general_settlement` 归口为「其他合同」，旧对上补录行由 PG 16 元数据 `DEFAULT 'other'` 自动归口为「其他合同」。

## 关键改动

1. **数据库迁移 `#415`**（`20261222170000_other_contract_unification`）：
   - `ProjectAffiliateCompanyContract` 新增 `"contractType" TEXT NOT NULL DEFAULT 'other'`、重建 5 类对上 CHECK 并在不可变触发器中冻结该列；
   - `ProjectAffiliateContractFact` 与 `ExternalContractApplication` 扩展允许 `'other'`，保留旧别名并在库层拦截对上选择 `'general_direct_payment'`；
   - 更新 `jg_validate_signed_settlement_exact_fact()`、`jg_guard_payment_text_agreement_v1()` 及 5 个 `ContractWorkCompletion` SQL 函数（防止走结算的其他合同重复计入完工成本）；
   - 原位哈希校验修补 4 个 `jg_*_signed_settlement_*_v1` 函数，排除直付合同进入已签结算并在对上快照透出 `c."contractType"`；零触碰 8 张 SHA-256 闭包锁定业务表与 `jg_file_business_binding_columns()`。
2. **共享领域（`@jiangkong/shared-domain`）**：统一 6 键/5 键常量与 `settlementMode` 优先辅助函数（`isDirectPaymentContract`、`isSettlementRequiredContract`、`normalizeContractTypeKey`、`canonicalContractTypeLabel`）。
3. **后端全链路（`services/api/src/**`）**：覆盖新签/工作台/审批/用章、表外对上用印与补录、历史接管、已签结算与经营成本适配、付款申请/可付额度/预付款、项目资金计划及经营台账读模型，新增真实 PG16 专项测试 `services/api/src/database/other-contract-unification.pg.spec.ts`。
4. **前端全入口（`apps/web-admin/src/**`）**：覆盖表内新签、表外/对上用印、表外/对上已签补录（桌面台账与移动端卡片对齐）、历史接管、合同台账/详情、付款工作台、资金计划与审批流配置，并刷新全站页面动作/API 清单及活文档。

## 本地验证结果

- **分档与基线门禁**：
  - `pnpm verify:verification-tier:local`：识别为 `T1`（119 文件）；
  - `pnpm check:migration-baseline`：PASS（`415` 份迁移，零漂移；全部 6 处迁移基线文件已同步至 `415`）；
  - `node services/api/prisma/run-runtime-role-grants-local.cjs`：PASS（`staticScanInvokedFunctions: 102`, `staticScanUngranted: 0`, `verifiedFunctionCount: 32`, `liveCallsVerified: 34`, `cleanupVerified: true`）；
  - `node scripts/inspect-pol21-cross-domain-acceptance.mjs --check --require-ready`：PASS（`15/15 mainlines`）；
  - `node scripts/inspect-release-manifests.mjs --check`：PASS（全部 11 项发布清单与 POL-21/POL-23 门禁通过）；
  - `pnpm test:ci-orchestration`：PASS（`293/293`）；
  - `pnpm check:architecture-boundaries`：PASS（`1895` 生产源码文件，0 项新增违规）。
- **真实隔离 PostgreSQL 16（受限角色 `jiangkong_runtime`，一次性容器均已按规范清零）**：
  - 迁移 `#415` 原文双次幂等执行与 4 个原位补丁函数 OID/ACL 校验：PASS；
  - `services/api/src/database/other-contract-unification.pg.spec.ts`：PASS（1/1，完整证明表内/表外 `other` 结算入 `other_project_cost` 与预付款、`general_direct_payment` 在结算和预付款双层被拒、`other` 在完工确认和文字约定直付被拒、对上 5 类持久化及默认 `other`）；
  - `pnpm verify:contract-simple-takeover:local`：PASS（6/6）；
  - `pnpm verify:issue421-ledger:local`：PASS（6/6）；
  - `services/api/src/database/external-upward-contract-and-payment.http.pg.spec.ts`：表外 6 项、对上 5 项、用印归档与补录全链路通过；
  - `services/api/src/database/contract-classification-cleanup.spec.ts` + `wave1-money-auth-regressions.spec.ts`：PASS（22/22）。
- **单测、静态与 UI 治理门禁**：
  - `@jiangkong/shared-domain`：47 文件 392/392 测试 + `build` / `typecheck` / `lint` 全绿；
  - `@jiangkong/api`：33 组 Jest 1,520 条通过 + `typecheck` / `lint` 全绿；
  - `@jiangkong/web-admin`：20 份 Vitest 356/356 通过 + `typecheck` / `lint` / `check:ui`（339 文件 0 违规）全绿；
  - `pnpm check:business-language`、`pnpm inspect:whole-site-page-actions`、`pnpm inspect:whole-site-web-api`、`pnpm inspect:whole-site-capabilities`、`pnpm inspect:whole-site-route-usage`、`pnpm inspect:whole-site-capability-matrix` 全绿。

## 未覆盖边界（交由 PR / `main` CI 补齐）

- 依赖仓外生产归档闭包安装器的本地受限套件（`verify:line-a-real-db:candidate:local`、`verify:contract-classification:local`、TLS 归档 `issue418-signed-operating.pg.spec.ts`、`issue665-historical-takeover-operating-ledger.pg.spec.ts`、`contract-advance-559.http.pg.spec.ts`）与完整 Playwright 浏览器 E2E，将在 PR CI 与合并后 `main` CI 的全量 PG16 与 E2E 门禁中完成最终回归。
