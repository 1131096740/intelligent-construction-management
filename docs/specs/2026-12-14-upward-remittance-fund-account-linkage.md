# 对上合同收款（施工企业转我方）自动联动公司资金余额与项目资金池正式规格与开发计划

| 项目 | 内容 |
| --- | --- |
| 日期 | 2026-12-14 |
| 决策来源 | 业务所有者 `/grill-me` 8 轮逐项拍板确认 + 代码现状核查（`ProjectUpstreamFundFact`、`FundAccountBalanceRegistration`、`ProjectConstructionPaymentCorrectionService`、`FundAccountLedgerPanel`） |
| 适用范围 | 对上合同收款（`affiliate_remittance_to_company`）、公司对公户余额与项目可用资金池（`FundAccountBalanceRegistration` / `FundAccountSourceBatch`）、施工企业付款更正/红冲（`OPS-09`）、资金账户明细账与 Excel（`.xlsx`）导出 |
| 变更分档 | **T1**（资金与不可逆：涉及数据库迁移、公司对公户余额守恒与来源批次扣减/更正、跨 `correction` 拦截、权限收口与审计日志） |
| 迁移占位 | 紧随当前 `main` 基线 `#394`（`20261214010000_s2_a_db_hardening_and_refresh_family`），按实际合入顺序占下一可用迁移编号（`#395` 或 `#396`） |
| 同步活文档 | 交付合并后同步更新 [`docs/specs/operating-ledger-and-funds.md`](operating-ledger-and-funds.md) 第 1.1 节（`OPS-06`、`OPS-09`）与第 4.2 节 |

---

## 一、背景与 8 项所有者拍板结论

此前项目总览中的两处「施工企业转我方（`affiliate_remittance_to_company`）」入口（「登记施工企业付款 → 转我方」弹窗与「上游资金事实」页签）仅写入 `ProjectUpstreamFundFact` 与项目经营总账投影，**未联动收款公司的 `FundAccountBalanceRegistration` 与 `FundAccountSourceBatch`**，导致每次收到工程款后财务都必须再去「资金账户 → 各公司资金」手工做余额核对更正；同时旧链路还存在「待确认中间态导致核对日漂移」「强制认领已核验银行流水」「会计角色具写权限与全站只读治理冲突」三处历史遗留问题。

经所有者 8 轮 `/grill-me` 最终拍板结论如下：

| 编号 | 决策主题 | 最终结论 |
| --- | --- | --- |
| D1 | 入口统一与取消待确认中间态 | 取消「转我方」的 `pending_confirm` 中间态；「登记施工企业付款 → 转我方」弹窗与「上游资金事实」页签统一改为**有权限的财务人员核实到账后一步直接确认生效**，并在同一数据库事务内联动收款公司对公户余额与项目可用资金池（彻底落位 `OPS-06` 并消除等待期核对日漂移）。 |
| D2 | 三态防错与资金来源批次 | 以确认当刻收款公司对公户最新已确认余额登记的核对日 `latestConfirmed.asOfDate` 为界，前后端与数据库三端强锁：① `occurredOn < asOfDate` 锁死 `included_in_opening`（已含当前余额，不动余额、不建批次）；② `occurredOn === asOfDate` 允许二选一；③ `occurredOn > asOfDate` 锁死 `post_opening_add`（实时增加公司对公户余额，并生成归属当前项目的可用来源批次：`sourceStatus = 'known'`, `projectStatus = 'project'`, `projectId = 当前项目`, `sourceName = '施工企业工程款 · <施工企业名>'`）。 |
| D3 | 未建期初 / 余额未知兜底 | ① 收款公司尚未登记任何已确认期初 → 阻断登记，前端快捷引导先去「资金账户 → 各公司资金」登记期初（余额不知可留空、先定核对日）；② 已有核对日但余额未知（`balanceYuan IS NULL`）或存在待复核余额更正 → 禁用 `post_opening_add`（加余额），但放行 `included_in_opening`（`occurredOn <= asOfDate`，不动余额）。 |
| D4 | 到账依据与银行流水认领 | 取消强制认领「已核验银行流水（`VerifiedBankTransactionObservation`）」——已有已核验流水仍可自愿关联认领防重，但不再强卡；禁用纯口头通知直接给公司余额加钱，统一要求财务核实实际到账后填写**核对文字依据（必填）** + 回单附件（选填）。 |
| D5 | 原单更正与来源批次占用 | 支持在收款原单上直接点「更正」（沿用 `OPS-09` 反转 + 重登留痕，不篡改原记录）：① **同公司只改金额**（且原单与更正后均为 `post_opening_add`）按**净差额**校验并直接调整该来源批次后代余额（改小只需后代批次可用余额 ≥ 调减差额，改大直接顺加差额）；② **换收款公司 / 日期改到核对日前由动转不动 / 整笔红冲**严格要求原来源批次后代可用余额（扣减留置转款与未覆盖旧实付分摊后）≥ 原入账全额，不足则拦截防透支。 |
| D6 | 跨「余额核对更正」保护 | 原收款加过余额后，若收款公司账户做过已确认的「余额核对更正（`kind = 'correction'`, `version > 原入账 version`）」，严禁自动回退或重加余额；前端明确预警，允许**财务主管**显式勾选「已核实当前余额无需回退，仅更正业务台账」+ 本人密码二次确认后放行（仅更新项目经营与对上台账，不动已校准账户余额）。 |
| D7 | 资金明细账与 Excel 导出 | ① 核对日后到账记为独立类型 **「对上合同工程款到账」**（计入期间收入小计，展示施工企业付款方、所属项目、对上合同/结算/发票摘要，支持一键跳转项目总览）；② 同公司改金额记为 **「对上合同工程款更正（差额 ±X 元）」**，换公司/红冲记为 **「对上合同工程款冲减」**（严禁跌落为 `"correction"`）；③ 核对日前已含期初默认折叠（不动余额、不计期间小计，勾选可见并保留原单金额列）；④ **资金账户业务明细账导出格式全面升级为标准 Excel 表格（`.xlsx`）**（后端复用 `exceljs`，带数字金额格式、表头冻结与防公式注入）。 |
| D8 | 权限收口与存量兼容 | ① **会计（`finance_accountant`）彻底收口为全量只读**（移除对上收款登记/确认写权限）；综合部保留付下游/施工企业扣费/业主付款权限，不再代录「转我方」；② **核对后实收加余额**：出纳（`finance_staff`）与财务主管（`finance_director`）均可核实回单后本人密码二次确认一步生效；③ **核对日前已含期初（不动余额）**：仅财务主管本人密码二次确认一步生效；④ **事后原单更正**：出纳/综合部主管/财务主管可发起，必须由**财务主管**本人密码二次确认生效（本人自审必填原因）；⑤ 线上已无历史「转我方」存量记录，新流程彻底关闭 `affiliate_remittance_to_company` 的 `pending_confirm` 入口（迁移仍顺带为测试/种子存量行安全回填 `included_in_opening`）。 |

---

## 二、核心账务与资金账户联动设计

### 2.1 新建「对上合同收款（转我方）」事务协议

在 `ProjectService.recordProjectUpstreamFundFact()` 处理 `factType === "affiliate_remittance_to_company"` 且 `entryKind === "original"` 时：

1. **权限与身份门控**：
   - 仅允许 `finance_staff`、`finance_director` 发起（剔除 `finance_accountant` 与 `comprehensive_director`）；
   - `openingTreatment === "included_in_opening"` 仅允许 `finance_director`；
   - 一律强制 `confirmedReceipt = true`、`basisType = "written"`（不接受纯口头通知或 `pending_confirm`）、**核对文字依据 `evidenceReference` 必填**、`evidenceFileId` 选填、**本人登录密码二次确认** + 审批签章快照。
2. **固定锁序（防死锁）**：
   - `Project (FOR UPDATE)` → `ProjectAffiliateSettlementLedger` → `RegisteredFundAccount (company:<companyEntityId>, FOR UPDATE)` →（若自愿关联了 `bankObservationReference`）`VerifiedBankTransactionObservation (FOR UPDATE)`。
3. **三态防错与账户前置校验**：
   - 查询目标公司对公户最新已确认登记 `currentReg`（`status = 'confirmed', orderBy version DESC`）及是否存在 `status = 'pending_review'` 的余额核对更正；
   - 若 `currentReg` 不存在 → 抛出 `409 Conflict`（带结构化错误码 `FUND_ACCOUNT_OPENING_REQUIRED`，前端展示「去登记该公司期初」直达链接）；
   - 令 `receivedOn = chinaDateOnly(occurredAt)`、`asOfDate = currentReg.asOfDate`：
     - `receivedOn < asOfDate`：强制 `openingTreatment === "included_in_opening"`；
     - `receivedOn > asOfDate`：强制 `openingTreatment === "post_opening_add"`；
     - `receivedOn === asOfDate`：允许二选一（前端必须显式选定并展示当日盘点提醒）；
   - 若 `openingTreatment === "post_opening_add"`：
     - 若 `currentReg.balanceYuan === null` 或存在 `pending_review` 余额更正 → 拦截报错；
     - 递增 `RegisteredFundAccount.writeRevision`；
     - 新建已确认 `FundAccountBalanceRegistration`：
       - `kind = "upward_remittance_receipt"`，`status = "confirmed"`，`version = latest.version + 1`，`previousRegistrationId = currentReg.id`，`asOfDate = currentReg.asOfDate`；
       - `balanceYuan = currentReg.balanceYuan + (amountCents / 100)`；
       - `coveredExecutionIds = currentReg.coveredExecutionIds`；
     - 克隆 `currentReg.sources` 全部现有来源批次（维护 `previousSourceBatchId` 血缘），并追加 1 条新来源批次：
       - `lineNo = maxLineNo + 1`，`previousSourceBatchId = null`；
       - `sourceStatus = "known"`，`sourceName = "施工企业工程款 · " + affiliate.name`；
       - `projectStatus = "project"`，`projectId = projectId`；
       - `amountYuan = amountCents / 100`；
     - 在 `ProjectUpstreamFundFact` 持久化 `fundOpeningTreatment = 'post_opening_add'`、`fundAnchorAsOfDate = asOfDate`、`fundAccountId = account.id`、`fundRegistrationId = newReg.id`、`fundSourceBatchId = newBatch.id`。
   - 若 `openingTreatment === "included_in_opening"`：
     - 不写 `FundAccountBalanceRegistration` 与 `FundAccountSourceBatch`；
     - 在 `ProjectUpstreamFundFact` 持久化 `fundOpeningTreatment = 'included_in_opening'`、`fundAnchorAsOfDate = asOfDate`、`fundAccountId = account.id`、`fundRegistrationId = null`、`fundSourceBatchId = null`。
4. **经营总账与自愿银行认领**：
   - 若请求携带 `bankObservationReference`，仍调用 `lockUpstreamRemittanceBankEvent` + `claimContractBankEvent` 防止重复认领；未携带时直接放行不强卡；
   - 同一事务调用 `operatingSources.appendConfirmedSourceIfEnabledInTransaction(...)` 更新项目经营总览与单公司分账。

### 2.2 事后原单更正（`OPS-09` 反转 + 重登）与单独红冲的资金联动矩阵

在 `ProjectConstructionPaymentCorrectionService`（`requestCorrection` 预检 + `confirmCorrection` 财务主管密码确认生效）中，当 `sourceType === "affiliate_remittance_to_company"` 时，先确定目标有效原单（`original` 或其最新已生效的链式更正单）对应的资金状态：

- **定位原批次后代与跨 `correction` 检查**：
  - 顺着 `previousSourceBatchId` 血缘追踪原 `fundSourceBatchId` 到收款公司当前最新已确认登记 `currentReg` 中的唯一后代批次 `descendantBatch`；
  - 检查是否存在 `FundAccountBalanceRegistration` 满足 `accountId = origAccount.id AND status = 'confirmed' AND kind = 'correction' AND version > origReg.version`（记为 `crossedCorrection = true`）；
  - 按现有资金池 3 项占用公式计算 `descendantBatch` 当前净可用额：
    $$\text{batchAvailableYuan} = \text{descendantBatch.amountYuan} - \text{heldTransferYuan} - \text{legacyUnallocatedYuan}$$

| 更正场景 | 前置校验与跨 `correction` 处理 | 资金账户执行动作（`confirmCorrection` 同事务） |
| --- | --- | --- |
| **场景 1：原单不动余额（`included_in_opening`）→ 更正后仍不动余额** | 无须动余额（若换新公司，新公司须已建期初且更正日期 ≤ 新公司核对日） | 不新建余额登记，仅写入 `reversal` + `correction` 业务事实并重放经营总账 |
| **场景 2：原单动余额 → 同公司只改金额（更正后仍 `post_opening_add`）** | 若 `crossedCorrection = true`：严禁自动调余额，除非财务主管显式传入 `skipFundBalanceOnCrossCorrection = true` 仅改业务账；未跨 `correction` 且净差额 $\Delta = \text{new} - \text{old} < 0$：校验 `batchAvailableYuan >= |\Delta|`；$\Delta > 0$ 直接放行 | 新建 1 条 `kind = 'upward_remittance_correction'` 余额登记，`balanceYuan = current + \Delta`，克隆来源批次并将 `descendantBatch` 调整为 `descendantBatch.amountYuan + \Delta`（记到 `correction` 事实的 `fundRegistrationId` / `fundSourceBatchId`） |
| **场景 3：原单动余额 → 日期改到核对日前（变 `included_in_opening`）或单独整笔红冲** | 若 `crossedCorrection = true`：走财务主管显式确认仅改业务账护栏；否则严格校验 `batchAvailableYuan >= origAmount` | 新建 1 条 `kind = 'upward_remittance_reversal'` 余额登记，扣减余额与 `descendantBatch` 整笔 `origAmount`（记到 `reversal` 事实的 `fundRegistrationId`） |
| **场景 4：原单动余额 → 换收款公司（公司 A → 公司 B）** | 按 `accountId ASC` 顺序双锁公司 A 与公司 B；公司 A 按场景 3 校验回退（若 A 跨 `correction` 需显式跳过）；公司 B 按新日期对照 B 核对日走三态防错（若 B 为 `post_opening_add` 须 B 余额已知且无待复核更正） | 公司 A 建 `upward_remittance_reversal` 扣回原全额；公司 B（若为 `post_opening_add`）建 `upward_remittance_receipt` 加新金额并新建项目来源批次 |
| **场景 5：原单不动余额 → 更正后变 `post_opening_add`**（例如错把核对日后日期填成了核对日前） | 校验目标公司余额已知且无待复核更正、更正后日期 ≥ 核对日 | 目标公司新建 `upward_remittance_receipt` 加新金额并新建归属当前项目的来源批次 |

> [!IMPORTANT]
> **防重复扣款 / 链式更正守卫**：若一笔原单已经生效过一次更正（即已存在 `status = 'confirmed'` 的 `reversal` + `correction`），再次发起更正时必须针对最新生效金额/最新 `fundRegistrationId` 与最新 `fundSourceBatchId` 计算（或明确以最新生效 `correction` 为基准发起下一次更正），严禁对已被冲回的原单重复扣回余额。

---

## 三、数据库迁移与 P0 技术红线

### 3.1 数据库迁移设计（紧随 `#394`，占下一可用编号 `#395`/`#396`）

1. **扩展 `FundAccountBalanceRegistration_transfer_kind_check`**：
   - 新增 3 个允许的 `kind`：
     - `'upward_remittance_receipt'`
     - `'upward_remittance_correction'`
     - `'upward_remittance_reversal'`
2. **扩展 `ProjectUpstreamFundFact` 列与约束**：
   - 新增列：`evidenceReference TEXT`、`fundOpeningTreatment TEXT`、`fundAnchorAsOfDate TEXT`、`fundAccountId TEXT REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT`、`fundRegistrationId TEXT UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT`、`fundSourceBatchId TEXT UNIQUE REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT`、`fundBalanceSkippedReason TEXT`；
   - 新增索引：`ProjectUpstreamFundFact_fundAccountId_status_occurredAt_idx`（供资金明细账按 `accountId` 高效查询）；
   - 新增表级 CHECK 约束：
     - `fundOpeningTreatment IS NULL OR fundOpeningTreatment IN ('post_opening_add', 'included_in_opening')`；
     - `fundAnchorAsOfDate IS NULL OR fundAnchorAsOfDate ~ '^\d{4}-\d{2}-\d{2}$'`；
     - 非 `affiliate_remittance_to_company` 事实的上述 `fund*` 列恒为 `NULL`；
     - `fundOpeningTreatment = 'included_in_opening'` 时强制 `fundRegistrationId IS NULL AND fundSourceBatchId IS NULL`；
     - `fundOpeningTreatment = 'post_opening_add'` 且 `fundBalanceSkippedReason IS NULL` 时强制 `fundAccountId IS NOT NULL`；
   - 存量回填（防呆）：为既有测试/历史 `affiliate_remittance_to_company` 行（若有）安全回填 `fundOpeningTreatment = 'included_in_opening'`（绝不动现有余额）。
3. **新增 SQL 守恒与防错约束触发器**：
   - **`FundAccountBalanceRegistration_upward_remittance_receipt`**：校验 `kind = 'upward_remittance_receipt'` 登记必须精确匹配一条已确认 `ProjectUpstreamFundFact(factType = 'affiliate_remittance_to_company', fundRegistrationId = reg.id)`，余额增量等于 `amountCents / 100`，且新增来源批次归属 `projectStatus = 'project', projectId = fact.projectId`、金额与总量完全守恒；
   - **`FundAccountBalanceRegistration_upward_remittance_correction`**：校验 `kind = 'upward_remittance_correction'` 余额变动与对应来源后代批次净变动精确一致、单批次余额 `>= 0` 且总余额守恒；
   - **`FundAccountBalanceRegistration_upward_remittance_reversal`**：校验 `kind = 'upward_remittance_reversal'` 余额扣减与对应后代批次扣减精确等于原单金额、单批次余额 `>= 0`，且不存在版本号大于原入账版本的已确认 `correction` 登记（跨 `correction` SQL 硬拦截）；
   - **三态日期守卫触发器**：对绑定了 `fundAccountId` 的 `affiliate_remittance_to_company` 原始入账行，在 DB 层复验 `post_opening_add => occurredOn >= fundAnchorAsOfDate` 与 `included_in_opening => occurredOn <= fundAnchorAsOfDate`。
4. **安全与动态门禁同步**：
   - 遵循 S2-A `PermissionGuard`：新增接口（含公司资金账户联动上下文查询与 Excel 导出接口）显式标注 `@RequireGlobalPositions(...)`；
   - 若新增独立写 Controller 同步登记 `operational-write-freeze.registry.ts`（`"finance"` 模块）；
   - 同步 5 处动态门禁链式哈希校验、`business-zeroing-policy` 与 `registered-payment-catalog`（如有涉及）；
   - 严禁触碰已 SHA-256 密封的 `jg_file_business_binding_columns()` 或 `FileObject` 触发器。

### 3.2 资金明细账与标准 Excel（`.xlsx`）导出升级

1. **后端明细账投影升级（`fund-account-history-details.ts`）**：
   - 完整映射 `upward_remittance_receipt`（对上合同工程款到账）、`upward_remittance_correction`（对上合同工程款更正）、`upward_remittance_reversal`（对上合同工程款冲减），**绝不跌落为 `"correction"`**；
   - 按 `fundAccountId` 汇总已确认且 `fundOpeningTreatment = 'included_in_opening'` 的对上合同工程款，作为默认折叠历史项吐出（`affectsBalance = false, includedInOpening = true`，严禁计入期间收支小计）；
   - 每条流水填充：付款方（施工企业名称）、收款方（收款公司名称）、项目名称、合同/结算/发票摘要、`detailPath` 指向对应项目经营总览。
2. **后端标准 Excel（`.xlsx`）导出接口**：
   - 新增独立导出接口（例：`GET /fund-account-ledger/export.xlsx` 或在独立顶层路径挂载，避免命中 `read-cache.ts` 对 `/fund-accounts/<单段>` 的 1.5s 缓存）；
   - 使用仓库已有的 `exceljs ^4.4.0` 生成 `.xlsx` 工作簿：
     - 复用与界面筛选完全一致的查询条件（账户、日期范围、业务类型、是否含历史已含期初记录、是否含非生效记录）；
     - 表头行冻结 + 自动列宽 + 金额列采用 Excel 标准千分位数值格式 `#,##0.00`（不再是纯文本，财务拿到可直接 `SUM` 求和）；
     - 严格保留防 Excel 公式注入转义（对文本列开头的 `=`, `+`, `-`, `@`, `\t`, `\r` 及前导空白/全角空格安全转义）；
     - 底部附带清晰口径说明（期间收入小计 / 期间支出小计仅汇总实时动余额记录，历史已含期初记录单列「原单金额（元）」且变动金额为 `0.00`）；
     - 权限：`finance_staff`、`finance_director`、`finance_accountant`、`comprehensive_director`、`chairman`、`general_manager`、`deputy_general_manager` 均可导出（含会计只读查账导出）。
   - 前端 `FundAccountLedgerPanel.vue` 将「导出 CSV」升级为 **「导出 Excel（.xlsx）」**，调用新导出接口直接下载 `<账户名>-业务明细账-<日期>.xlsx`。

---

## 四、可落地开发计划（3 批渐进交付）

建议按依赖拆为 1 个 Epic + 3 个可独立提测/合入的子批次（每批均跑全量对应门禁并在合入 `main` 后盯绿完整 CI）：

### 第 1 批（T1 · 数据库迁移、后端核心联动与更正闭环）
- **核心交付**：
  1. 编写迁移脚本（紧随 `#394` 占下一可用编号）：扩展 `FundAccountBalanceRegistration_transfer_kind_check`、`ProjectUpstreamFundFact` 新增资金联动列与约束、新增 3 个余额守恒与跨 `correction` 触发器及日期守卫、同步动态门禁与 Schema 校验测试；
  2. 新增收款公司资金账户三态上下文查询接口（供两处前端入口读取收款公司账户的 `asOfDate`、`balanceYuan`、`pendingReview`、`canRegisterPostOpening`、`canRegisterHistorical`）；
  3. 改造 `ProjectService.recordProjectUpstreamFundFact()` 处理 `affiliate_remittance_to_company`：
     - 收口权限（剔除 `finance_accountant` 与 `comprehensive_director`，按 `post_opening_add` / `included_in_opening` 区分出纳与财务主管）；
     - 关闭 `pending_confirm` 中间态与纯口头通知加余额；取消强制认领 `VerifiedBankTransactionObservation`（保留自愿关联防重）；要求 `evidenceReference` 必填 + 本人密码二次确认；
     - 同事务执行三态防错、未建期初/余额未知阻断、余额增量更新与新建归属当前项目的 `FundAccountSourceBatch`；
  4. 改造 `ProjectConstructionPaymentCorrectionService`（及 `recordProjectUpstreamFundFact` 的单独红冲路径）：
     - 实现第 2.2 节 5 大更正场景（同公司净差额调整原批次后代余额、换公司双锁回退再入账、日期切回核对日前整笔回退、跨 `correction` 预警与财务主管显式仅更正业务账护栏、防重复扣回守卫）；
  5. 补全单元与真实 PostgreSQL 16（`jiangkong_runtime`）集成测试：覆盖三态锁死、未建期初/余额未知拦截、部分花掉后同公司按差额调小/调大、超额调小拦截、换公司原子双锁、跨 `correction` 拦截与显式仅改业务账、会计角色 `403` 拦截。

### 第 2 批（T1 · 资金账户明细账投影与标准 Excel `.xlsx` 导出）
- **依赖**：`Blocked by 第 1 批`
- **核心交付**：
  1. 升级 `fund-account-history-details.ts` 与 `FundAccountService`：完整映射 `upward_remittance_receipt` / `upward_remittance_correction` / `upward_remittance_reversal` 与 `included_in_opening` 折叠历史记录，附带施工企业、项目与合同/结算/发票摘要及详情跳转路径；
  2. 新增后端 `exceljs` 标准 Excel 导出服务与控制器（带 `@RequireGlobalPositions`、数值金额格式、表头冻结、防公式注入、与筛选条件一致）；
  3. 补全 Jest 单元与 `.xlsx` 工作簿解析验证测试（用 `ExcelJS.Workbook().xlsx.load` 断言表头、数值单元格类型、小计口径与防公式注入）。

### 第 3 批（T2 · 前端两处录入入口升级、原单更正联动、明细账与活文档）
- **依赖**：`Blocked by 第 2 批`
- **核心交付**：
  1. 升级 `ConstructionEnterprisePaymentDialog.vue`（「登记施工企业付款 → 转我方」）与 `ProjectUpstreamAndExpenseTab.vue` / `ProjectOperatingOverviewPage.vue`（「上游资金事实」）：
     - 复用 `useFundAccountOpeningTreatment` 对接所选收款公司账户的最近核对日，展示三态防错、余额未知/未建期初快捷引导（「去资金账户登记期初」）、当日盘点提醒；
     - 取消「待确认」按钮与口头选项，统一为「核实到账一步确认」+ 核对文字依据必填 + 可选回单附件 + 可选银行流水认领 + 本人登录密码二次确认（绝不缓存 `localStorage`）；
     - 会计进入隐藏写操作入口（全量只读），综合部进入「登记施工企业付款」仅保留「付下游」分支；
  2. 升级 `ConstructionEnterprisePaidDrawer.vue` 原单更正弹窗：
     - 更正「转我方」时展示该笔收款资金联动影响提示（同公司差额调余额 / 换公司回退再入账 / 跨余额更正预警与财务主管「仅更正业务台账、不动已校准余额」显式勾选框）；
  3. 升级 `FundAccountLedgerPanel.vue` 与 `fund-account-ledger.helpers.ts`：
     - 新增「对上合同工程款到账 / 更正 / 冲减」筛选与展示标签、项目总览直达链接；
     - 将导出按钮升级为 **「导出 Excel（.xlsx）」** 对接第 2 批后端导出接口；
  4. 同步全站 web-api / page-action manifests，跑齐 Vitest、`typecheck`、`lint`、`check:ui` 与 `pnpm verify:verification-tier:local`；
  5. 同步更新 [`docs/specs/operating-ledger-and-funds.md`](operating-ledger-and-funds.md)。
