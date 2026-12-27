# Wave 3B 老板 4 张核心财务报表、内部银行总表与资金流水明细账跨表对齐（T1 主回执）

- **日期**：2026-12-27
- **分支**：`feat/wave3b-cross-reports-and-fund-flow`（基线 `origin/main` = `4ce8f4abe4c062820ac55de614a6ca31259ca6c7`，已含 Wave 3A PR `#962`）
- **实测候选 SHA**：`95c2fe3be7d0b2df7dd2870b3ad8844edd5e8664`（本回执提交紧随该候选 SHA，无代码改动）
- **自动计算分档**：`T1`（`pnpm verify:verification-tier:local` 触发资金/费用/报表核心路径）
- **数据库迁移**：**0 个新增迁移**（全读侧与来源适配器修正，仅查询 `jiangkong_runtime` 已有 `SELECT` 权限的业务表，物理银行账 0 双扣）
- **生产触碰**：**0 次**（未触碰 `jgzg-prod`、生产库或腾讯云 COS）

## 一、根治问题清单

### 1. 老板 4 张核心财务报表跨表口径对齐（`services/api/src/finance-reports/`、`operating-projection.service.ts`、`expense-claim-operating-source.adapter.ts`、`history-expense.service.ts`）
- **表 1《往来方全局对账总账》**：
  - 修复 V2 新版合同签约额全算成 `¥0.00`（识别 `numericProtocolVersion === 2` 及 `amountYuan` 兜底，不限额合同仍保持 0 分）；
  - 纳入挂靠表外施工企业合同/结算/付款事实（`ProjectAffiliateContractFact`、`ProjectAffiliateSettlementFact`、`SignedContractSettlement(outside_fact)` 期次去重、`ProjectAffiliatePaymentFact`），剔除对上内部协议与完整冲销记录；
  - 明确注释表 1（`已付 − 收票`）与表 3（`成本 − 收票`）独立欠票口径。
- **表 2《多项目对比总表》**：
  - 打通 Wave 3A 口径：自营项目业主回款纳入 `owner_payment_to_company(included_in_opening)`，对外实付完整吃进历史接管已付并可选透出 `historicalOpeningPaidYuan` / `cumulativePaidYuan`；
  - 修复存在待核定成本/毛利项目时顶部汇总卡「收入 − 成本 ≠ 毛利」：存在待核定项目时 `totalConfirmedCostYuan` 与 `totalOperatingProfitYuan` 同步置 `null`，并新增已核定项目同口径小计字段；
  - 支持 `?projectId=` 精准筛选（含 Excel 导出与 `ProjectVisibilityService` 可见性鉴权）。
- **表 3《各公司独立分账 / 资金矩阵》**：
  - 修复挂靠项目我方公司「0 收入巨额假亏损」：读取 `upward` `receivable_increase`（含 `CompanyEntityVersion` 映射、去重与冲销）计入 `confirmedRevenueYuan` 与 `operatingProfitYuan`；
  - 在 `operating-projection.service.ts` 对 `scope.kind === "company"` 安全启用 `collectRefunds`（仅归属该公司的退款恢复债务公司应付并扣减对外实付）；
  - 为报销与历史无合同费用应付分录补齐公司 `debtor` 主体（尊重非参与代付 `originalDebtorCompanyId: null` 边界）；
  - 根治 Pass 4 幽灵内部债（过滤已冲销报销、作废零采及退回代付方银行退款）并完善 Pass 3 / Pass 7 本金归还销账，消除与统一借款总台账打架。
- **表 4《公司日常 / 统筹费用总表》**：
  - 统一损益期初口径（银行手续费、混池回流手续费、营业外收入与历史费用/线下补录保持一致）；
  - 保留已凭票冲抵的无项目员工暂支线下补录（仅按 `loanOffsetAmountCents > 0n` 计入且不与线上报销双算）；
  - 修复死链：两处不存在的 `/综合采购` 修正为 `/综合采购申请/:id`。

### 2. 《资金流水明细账》4 项核心根治（`services/api/src/fund-flow/`）
- **补齐 4 类缺失现金来源（SQL Pushdown `UNION ALL` + JS `readFromResolved` 双路径 100% 一致与去重）**：银行退款（合同/报销/零采）、项目现金回流登记（排除 `included_in_opening` 与 `company_pool`）、营业外收入登记、核对日后线下已付补录，均参与滚动余额计算且只查 `jiangkong_runtime` 已授权业务表。
- **修复冲销方向倒挂**：识别 `OperatingFact.entryKind === "reversal"` 与负向更正，保留原流向并标识冲销标签，汇总指标按红字冲减原侧严格守恒（`inflow - outflow + refund === netCashFlow`），彻底杜绝 10 万付款冲销虚增 10 万收/付。
- **修复待补合同暂付款**：补齐 `temporary_contract_advance_event` 标签、退款分类（不再误归 `transfer_in`）、原单详情链接 `/待补合同暂付款/:advanceId` 与对手方提取。
- **修复 Excel 导出求和翻倍 + 补回对手方/经办人**：移除第 7 列无符号金额 `total: "sum"`，新增独立求和的「流入金额（元）」「流出金额（元）」「净变动（元）」三列并补回「对手方」「经办人」（覆盖缓冲导出与流式导出）。

### 3. 《内部银行总表》与《老板财务报表中心》前端修平（`apps/web-admin/`）
- **内部银行总表**：严格区分「所选历史截止日早于账户核对日」与「真未完成期初核验」，不再误藏集团实盘余额或误变黄警；手机端卡片状态标签改为严格绑定综合净头寸（含期初）符号，消灭 `+¥490 万` 配红标；切换截止日期同步刷新已展开项目流水（带递增序号防竞态）。
- **老板财务报表中心**：切 Tab 独立记忆/清理搜索词与专属参数，杜绝跨 Tab 误筛空；表 2 支持 `?projectId=` 路由参数聚焦下钻（含查询与导出）并提供一键「查看全部项目」清除条。

## 二、验证命令与实测结果（候选 SHA `95c2fe3be7d0b2df7dd2870b3ad8844edd5e8664`）

| 门禁类别 | 执行命令 | 实测结果 |
| --- | --- | --- |
| 分档判定 | `pnpm verify:verification-tier:local` | 自动判定 **T1**（23 代码改动文件） |
| 后端编译/类型/Lint | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck && lint && build` | **0 错 0 告警** |
| 后端受影响全量单测 | `pnpm --filter @jiangkong/api run test --config jest.runtime.config.cjs --maxWorkers=4 --changedSince=origin/main` | **306/306 运行时套件通过（5,229 用例通过）**（注：仅 1 个依赖本地常驻 5432 的 `.pg.spec` 因无常驻库失败） |
| 后端核心定向单测 | `pnpm --filter @jiangkong/api test -- --runInBand src/finance-reports/ src/fund-flow/ src/operating-projection/operating-projection.service.spec.ts src/expense-claim/expense-claim-operating-source.adapter.spec.ts src/history-expense/history-expense.service.spec.ts src/core-flow/ledger-excel-streaming.spec.ts` | **8/8 套件，200/200 用例通过** |
| 架构边界与规范 | `node --test scripts/check-architecture-boundaries.test.mjs && pnpm check:architecture-boundaries && node scripts/check-business-language.mjs && pnpm --filter @jiangkong/api check:business-errors` | **9/9 边界测试通过、1,944 文件 0 新增违规、1,299 文件错误规范通过** |
| 前端 UI / 类型 / Lint / 全量单测 / 生产构建 | `pnpm --filter @jiangkong/web-admin check:ui -- --strict-baseline && typecheck && typecheck:e2e && lint && test && build` | **353 文件 0 违规、518/518 测试文件 3,560/3,560 用例通过、生产构建成功** |
| 全站发布清单 | `pnpm inspect:release-manifests --skip-build` | **1,167 路由、1,058 包装、738 页面动作、POL-21 15/15、0 阻塞** |
| 浏览器 P0 冒烟 | `CI=true pnpm --filter @jiangkong/web-admin test:e2e:p0` | **21 passed, 2 skipped（24.2s）** |
| 真实隔离 PG16 #1 | `node services/api/prisma/run-contract-simple-takeover-local.cjs` | **PASSED（6/6，15.5s）** |
| 真实隔离 PG16 #2 | `pnpm verify:issue417-history-expense:local` | **PASSED（1/1，7.8s）** |
| 真实隔离 PG16 #3 | `node services/api/prisma/run-issue420-approval-center-local.cjs` | **PASSED（3/3，10.4s）** |
| 真实隔离 PG16 #4 | `node services/api/prisma/run-issue421-ledger-local.cjs` | **PASSED（6/6，9.0s）** |
| 真实隔离 PG16 #5（最小权限角色） | `node services/api/prisma/run-runtime-role-grants-local.cjs` | **PASSED（7.1s，`jiangkong_runtime` 非超管，102 函数 0 漏授，34 活调全过，`cleanupVerified: true`）** |
| 真实隔离 PG16 #6（资金流水真 SQL Pushdown） | `issue418-operating-dedup.pg.spec.ts` G5（worker 实库验证） | **PASSED（144 ms）** |

## 三、未覆盖边界与下一步

1. **未推未合未上线**：本分支目前仅保存在本地，待业务所有者确认后推送并创建 Wave 3B T1 PR，合入 `main` 后继续全程盯绿 `main` 全量 CI（含远端 3 组 PostgreSQL 16 核心门禁与 4 分片全量后端单测）。
2. **全站阴影与质感升级（A 档 vs C 档）**：保持未改动状态，待业务所有者看完实景对比图拍板后，另起独立干净的前端质感 PR 落地。
