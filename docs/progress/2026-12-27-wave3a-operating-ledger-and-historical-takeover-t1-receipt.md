# Wave 3A 经营账与历史接管口径全链路修平（T1 主回执）

- **日期**：2026-12-27
- **分支**：`feat/wave3a-operating-ledger-and-historical-takeover-truth`（基线 `origin/main` = `47ff6a73b8f8e9ad6d82fdef5e22484b6ae865e0`）
- **实测候选 SHA**：`153002be8a0d0e31056f01d746c6155c14a4e157`（本回执提交紧随该候选 SHA，无代码改动）
- **自动计算分档**：`T1`（`pnpm verify:verification-tier:local` 触发资金/合同/结算/台账/费用关键路径）
- **数据库迁移**：**0 个新增迁移**（全部读侧归约修平兼容存量线上 `OperatingFact` / `OperatingImpactEntry` 数据，物理银行账户与内部银行总表余额 0 双扣）
- **生产触碰**：**0 次**（未触碰 `jgzg-prod`、生产库或腾讯云 COS）

## 一、根治问题清单

### 1. 经营账核心归约与读侧（`services/api/src/operating-projection/`、`services/api/src/project/`）
1. **全周期历史期初已付归集（零物理资金双扣）**：`operating-projection.reducer.ts`（流式与内存版共享 `classifyFactOpeningAdjustments` 100% 一致）覆盖 7 类无资金流出历史已付通道（历史合同期初已付含超结算预付 `settlement_payable_offset` / `advance_opening_paid` 与 `generic_historical_cost`、费用报销 `included_in_opening`、零采 `included_in_opening`、线下已付补录非借款、历史费用批次/更正 `paid`/`partially_paid`、历史经营接管下游已付、合同付款执行 `included`），严格排除 `evidenceLevel === "C"` / 对上收款 / 内部调拨；输出 `actualFunds.historicalOpeningPaidCents` 与 `cumulativePaidCents = confirmedProjectOutflowsCents + historicalOpeningPaidCents`。
2. **`JGXM-001` 五连错根治与 `cashCeilingCents` 守恒**：
   - 修复挂靠项目 `nonNegativeUsableCashStart` 吞掉我方垫付负头寸（`-¥104,023.00`）的问题，采用 `effectiveAdvanceOrDeficit = max(nonNegative(companyAdvance), negativeHolderDeficit)` 兼顾既有 `#1077` 垫资不双扣与实际负头寸不漏扣；
   - 项目视角下对称归集自营 `owner_payment_to_company(included_in_opening)` 到项目累计实收与现金上限，并抑制挂靠 `affiliate_remittance_to_company(included_in_opening)` 单边蒸发资金；
   - 幂等兼容存量线上反方向 `owner_payment_to_affiliate` 的 `receivable_decrease` 分录；`constructionEnterprisePaidCents` 排除 `owner_payment` 冲销；
   - `JGXM-001` 真数精算闭环：`项目累计实收 ¥53,282,414.08`、`已实付 ¥20,798,664.01`（历史期初 `¥20,694,641.01` + 上线后出账 `¥104,023.00`）、`下游应付 ¥9,240,699.07`、`按现金算最多可分 ¥23,243,051.00` === `毛利 ¥29,795,511.44 − 业主未付 ¥6,552,460.44`（零分误差）。
3. **对外出借抵扣付款退款/更正 409 崩溃修复**：`operating-projection.service.ts` 读取并守恒校验 `outboundLoanOffset.{offsetAmountCents, cashPaidCents}`，按真实净现金流出核对分录（全额抵扣允许 0 条现金分录），兼容旧持久化快照缓存刷新。
4. **线下已付补录员工暂支补齐应收**：`offline-paid-backfill-projection.ts` 为 `employee_loan` 补齐 `receivable_increase`，与适配器跳过 `sourceOfflineBackfillId` 配套实现单源不重放。
5. **经营概览读侧与业主余额修复**：`project-operating-read.ts` 输出 `actualPaidCents = cumulativePaidCents` 与 `historicalOpeningPaidCents`，并将 `upstreamFunds.affiliateDeductionCents` 由误绑预计清分费用改为已确认 `affiliate_deduction` 事实净额；`project-owner-balance.ts` 纳入自营 `owner_payment_to_company(included_in_opening)`（带 `NOT EXISTS` 防双算）。
6. **完整性校验去假绿标**：`project-overview-integrity.ts` 在成本存在 >20% 不可解释已付+应付缺口或存在 C 级证据/数据缺口时诚实标记 `moneyComplete: false`。

### 2. 7 类历史接管与源头适配器修复（`packages/shared-domain/`、`services/api/src/`）
- **T-03**：`project-operating-source.adapter.ts` 修复 `owner_payment_to_affiliate` 方向反转（由错增应收改为正确减应收）并覆盖无结算预收款。
- **T-02**：`contract-takeover-operating-source.adapter.ts` + `contract-simple-takeover.service.ts` 保留 4 步简易接管超结算历史预付款（`settlement_payable_offset` 完整记入 `fact.amountCents` 而不超扣应付；纯预付新增 `advance_opening_paid` 非现金事实）。
- **T-06**：`temporary-contract-advance-operating-source.adapter.ts` 支持 `included_in_opening` 跳资金扣减、`public_cash` 走公共现金科目、转挂合同时同步核减合同应付。
- **T-08**：`expense-claim-operating-source.adapter.ts` 跳过带 `sourceOfflineBackfillId` 的员工借款记录，杜绝与线下补录双扣资金/双计应收。
- **T-01 零采支线**：`spot-procurement-operating-source.adapter.ts` 核实零采无 `payable_increase` 绝不误发负应付，透传 `openingTreatment: "included_in_opening"` 并在归约器计入全周期历史已付而不扣当前银行账。
- **T-07**：`packages/shared-domain/src/operating-takeover.ts` + `operating-takeover.service.ts` 将施工企业拨款默认事实类型改为 `fund_movement`（防业主回款双算）、隔离 `LSFY-` 历史费用批次、补齐 `historical_expense` / `employee_advance` 缺失 `payable_increase`。
- **T-09**：`history-expense.service.ts` + `operating-ledger.module.ts` 在批次汇总金额（`summary`）排除已被更正取代的原行（1000 改 700 汇报 700 而非 1700，同时保持批次物理行数 `activatedRows` 与 `totalRows` 语义对齐），并注册 `history_expense_batch` / `history_expense_correction` 来源适配器打通 `compareProject()`。

### 3. 《项目经营驾驶舱》诚实口径展示（`apps/web-admin/`）
- 挂靠项目将 `我方实际到账` 诚实标为 `项目累计实收（含业主付施工企业）` / `项目累计实收`，并常显 `施工企业已转我方`（即使 `¥0.00` 亦不折叠）；自营总包保持 `我方实际到账`。
- `已实付（全周期累计）` 存在历史期初已付时拆解 `其中：历史接管期初已付` 与 `其中：财务已记出账（上线后）`，旧接口平滑降级。
- `JgStatusBar` 与 Hero 第 3 卡动态区分 `下游应付占用` / `预留与争议锁定` / `下游应付及预留锁定`，水位占比升级为 1 位小数（`JGXM-001` 实测 `39.0% / 17.3% / 43.6%`，零误差告警）。

## 二、验证命令与实测结果（候选 SHA `153002be8a0d0e31056f01d746c6155c14a4e157`）

| 门禁类别 | 执行命令 | 实测结果 |
| --- | --- | --- |
| 分档判定 | `pnpm verify:verification-tier:local` | 自动判定 **T1**（41 代码改动文件） |
| 共享领域 | `pnpm --filter @jiangkong/shared-domain build && test` | **49/49 文件，410/410 用例通过** |
| 后端编译/类型/Lint | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck && lint && build` | **0 错 0 告警** |
| 后端全量运行时单测 | `pnpm --filter @jiangkong/api run test --config jest.runtime.config.cjs --maxWorkers=4` | **983/983 运行时套件通过（12,590 用例通过）**（注：仅 1 个依赖本地常驻 5432 端口的 `.pg.spec` 因无常驻库跳过/失败，所有业务套件 0 失败） |
| 架构边界与规范 | `node --test scripts/check-architecture-boundaries.test.mjs && pnpm check:architecture-boundaries && node scripts/check-business-language.mjs && pnpm --filter @jiangkong/api check:business-errors && pnpm test:ci-orchestration` | **9/9 边界测试通过、1,944 文件 0 新增违规、293/293 CI 编排测试通过** |
| 前端 UI / 类型 / Lint / 全量单测 / 生产构建 | `pnpm --filter @jiangkong/web-admin check:ui -- --strict-baseline && typecheck && typecheck:e2e && lint && test && build` | **353 文件 0 违规、518/518 测试文件 3,554/3,554 用例通过、4,931 模块生产构建成功** |
| 全站发布清单 | `pnpm inspect:release-manifests --skip-build` | **1,167 路由、1,058 包装、738 页面动作、POL-21 15/15、0 阻塞** |
| 浏览器 P0 冒烟 | `CI=true pnpm --filter @jiangkong/web-admin test:e2e:p0` | **21 passed, 2 skipped（22.5s）** |
| 真实隔离 PG16 #1 | `node services/api/prisma/run-contract-simple-takeover-local.cjs` | **PASSED（6/6，14.2s）** `SIMPLE_TAKEOVER_RECEIPT` |
| 真实隔离 PG16 #2 | `pnpm verify:issue417-history-expense:local` | **PASSED（1/1，8.5s）** `ISSUE417_RECEIPT` |
| 真实隔离 PG16 #3 | `node services/api/prisma/run-issue420-approval-center-local.cjs` | **PASSED（3/3，10.2s）** `ISSUE420_RECEIPT` |
| 真实隔离 PG16 #4 | `node services/api/prisma/run-issue421-ledger-local.cjs` | **PASSED（6/6，8.9s）** `ISSUE421_RECEIPT` |
| 真实隔离 PG16 #5（最小权限角色） | `node services/api/prisma/run-runtime-role-grants-local.cjs` | **PASSED（6.8s，`jiangkong_runtime` 非超管，102 函数 0 漏授，34 活调全过，`cleanupVerified: true`）** |
| 视觉渲染复核 | Playwright 1440px / 390px 实拍 `JGXM-001` 修平后驾驶舱并逐图目视核验 | 0px 横向溢出，4 张 KPI、3 段水位条、现金口径拆解与水印完全符合预期 |

## 三、未覆盖边界与下一步

1. **未推未合未上线**：本分支目前仅保留在本地，待业务所有者明确确认后推送、创建 T1 PR，合入 `main` 后全程盯绿 GitHub Actions 全量 CI（含远端 3 组 PostgreSQL 16 核心门禁与 4 分片后端单测）。
2. **Wave 3B 跨报表对账对齐尚未开始**：老板 4 张核心财务报表（往来方总账 V2 金额/挂靠表外合同、多项目总表待核对卡片、公司独立分账/资金矩阵假亏损与幽灵欠款、日常费用表期初口径与死链）、内部银行总表早截止日误报警、资金流水明细账补录/冲销/Excel 导出求和将在 Wave 3A 合入后紧接作为 Wave 3B 独立 PR 推进。
3. **老旧遗留本地 PG16 脚本说明**：历史脚本 `run-pol108-operating-projection-local.cjs` / `run-issue780-upward-remittance-local.cjs` 依赖旧期（2026-11-18）阶段化迁移脚本，未在本次业务变更中改动测试基建；本轮真实 PostgreSQL 16 验证已由现役 4 组 CI 核心门禁 + `issue417-history-expense` 真实隔离容器覆盖，无容器/匿名卷残留。
