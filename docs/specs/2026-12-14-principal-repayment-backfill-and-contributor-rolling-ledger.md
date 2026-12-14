# 垫资/借款「全额录借入 + 出资方滚动归还补录」正式规格与实施拆解

| 项目 | 内容 |
| --- | --- |
| 日期 | 2026-12-14 |
| 决策来源 | 业务所有者 `/grill-me` 10 轮逐项拍板确认（替代 `2026-12-10` 垫资三态历史归还总额字段方案） |
| 适用范围 | 资金账户（公共现金、启用中公司对公户、非系统历史外部渠道）、垫资与借款、付款产生的公司替项目垫资、待归还本金、已归还本金补录、资金明细账与首页/资金页待办 |
| 变更分档 | **T1**（资金与不可逆：涉及迁移 `#395`、账户余额守恒与来源批次扣减、出资方并发锁与滚动抵扣、5 表私有文件守卫、权限与冲销链路） |
| 同步活文档 | 交付合并后同步更新 [`docs/specs/operating-ledger-and-funds.md`](operating-ledger-and-funds.md) 第 4.2 节与第 3.2 节 |

---

## 一、业务痛点与 10 项所有者拍板结论

此前（`2026-12-10` Epic `#687`）在新建历史垫资时仅提供「未归还 / 接管前已部分归还 / 接管前已全额还清」三选一及一个已还总额字段，存在三类现实断层：
1. 接管前已归还只留一个总额数字，无法记录逐笔归还日期、付款账户/外部渠道、第三方代收说明、归还凭证附件，也不会在付款账户历史明细中留痕；
2. 接管基准日之前借入、但接管之后线下已实际还掉的本金没有免审批补录通道（「待归还本金」只有发起归还申请入口，「线下已付补录」仅覆盖 4 类无合同支出）；
3. 实际业务中常见**一笔实付合并归还同一出资方的多笔借入（含跨项目）**，甚至**单笔归还超出当前已录借入本金**（尚有更早旧借入待补录或形成滚动往来余款）。

经所有者 10 轮 `/grill-me` 最终拍板结论如下：

| 编号 | 决策主题 | 最终结论 |
| --- | --- | --- |
| D1 | 核心记账模式 | 统一改为 **「全额录借入 + 逐笔补录已归还」**；新建/重提「垫资与借款」页移除旧「历史归还状态 / 接管前已还金额」三态字段；所有已发生的线下归还（不分接管前后）统一走「已归还本金补录」逐笔核销并挂凭证；接管后尚未归还的剩余本金继续走现有「发起归还申请 → 审批 → 登记实际归还」。 |
| D2 | 合并归还与超还 | 支持 **「1 笔归还单 → 核销同一出资方的多笔借入」**；实付金额大于当前可核销借入本金（含尚未录借入先录还款）时不卡单，超出部分自动挂为该出资方的 **「超还 / 待核对差额」**。 |
| D3 | 超还差额消化 | 系统 **自动按借入时间从早到晚冲抵**，无需人工逐笔手工点选冲抵。 |
| D4 | 自动冲抵时间边界 | **不限日期先后，按同一出资方滚动往来自动抵扣**：无论是后续补录更早的历史借入，还是以后新发生的借入，只要该出资方名下挂有超还差额，一律自动优先抵扣。 |
| D5 | 归集维度与适用范围 | 按 **「同一出资方」跨项目统一滚动抵扣**（含公司日常）；适用来源同时纳入 **①「垫资与借款」到账单（接管前 + 接管后，不含公司自有本金）** 与 **②「付款时自动生成的公司替项目垫资（`RegisteredPaymentProjectAdvance`）」**。（「公司代付」继续走公司互转台账。） |
| D6 | 付款渠道与第三方代收 | **付款渠道**：系统账户（公共现金、启用中公司对公户）按「付款账户最近余额核对日」走三态防错（早于不动余额 / 同日二选一 / 晚于扣余额并分摊来源批次）；同时放开 **「非系统登记渠道 / 外部付款」**（仅不动余额，填清渠道说明）。**实际收款方**：默认等于被冲抵的原出资方，允许勾选/切换为 **「原出资方指定第三方代收」**（必填实际收款人/单位名称与代收依据），资金打给第三方、账务仍冲抵原出资方借入本金。 |
| D7 | 权限与复核把关 | 完全对齐「线下已付补录 & 历史收款补录」**双轨财务把关**（不走管理层事前审批）：公共现金「核对日后扣余额」仅限在任综合部主管（现金保管人）本人密码二次确认一步生效；公共现金「核对日前不动余额」支持现金保管人或财务主管密码确认一步生效、出纳提交待财务主管复核；公司对公户（含动/不动余额）与外部渠道由财务主管密码确认一步生效、出纳提交待财务主管复核；会计与高管全量只读。 |
| D8 | 冲销作废与联动 | 补录单允许财务主管（公共现金含在任保管人）密码二次确认冲销并自动重算滚动抵扣（跨余额更正红线同现有）；**原借入单只要没有未终止的「正式归还申请」即可直接冲销**，原本冲抵在它身上的补录金额自动顺延重算到该出资方的下一笔借入或挂回「超还差额」。 |
| D9 | 凭证要求 | 核对文字依据必填（勾选第三方代收时，实际收款方名称与代收依据必填），图片/PDF 凭证附件选填。 |
| D10 | 历史垫资出资方约束 | 取消旧「已全额还清」状态后，历史垫资**一律必须明确实际出资方**（禁止选「出资方待核对 `unknown`」）；「个人 / 其他出资方」在录借入与补录归还时均提供**已有出资方下拉联想（支持新增）**，防止同名写重拆账。 |

---

## 二、领域模型与出资方滚动抵扣数学公理

### 2.1 统一出资方归集键（`contributorKey`）

为解决「个人 / 其他出资方」现有代码中每张 `RegisteredFundAdvanceReceipt` 单独生成随机 `contributorId` 导致无法跨单归集的问题，引入规范化的出资方归集键（共享纯函数，前后端与 SQL 一致）：

- **名称规范化函数 `normalizeContributorName(raw)`**：将全角空格 `\u3000` 转为半角空格、首尾去空白、连续空白压为单个空格。
- **归集键生成规则**：
  - `company`：`company:<companyEntityId>` —— 同时匹配 `RegisteredFundAdvanceReceipt(contributorKind = 'company', contributorId = companyEntityId)` 与 `RegisteredPaymentProjectAdvance(creditorCompanyId = companyEntityId)`；
  - `construction_enterprise`：`construction_enterprise:<businessPartyId>`；
  - `person`：`person:<normalizeContributorName(name)>`；
  - `other`：`other:<normalizeContributorName(name)>`。
- `RegisteredFundAdvanceReceipt` 与新增的 `PrincipalRepaymentBackfillRecord` 均持久化 `contributorKey`（及 `contributorKind`、`contributorId`、`contributorNameSnapshot`），新建个人/其他出资方单据时优先从历史已生效/待复核单据去重生成的联想列表中选择，避免同人不同写法拆成两套往来账。

### 2.2 滚动往来池计算公理（确定性投影，零脏快照）

不持久化易失真的逐笔静态分摊表，而是在统一并发锁下对**同一出资方 `contributorKey`** 执行确定性 FIFO 投影，确保任何借入新增/冲销、补录生效/冲销、正式申请变更后账面 100% 自洽：

1. **收集该出资方全部有效待还本金来源（Origins）**，按 `(occurredOn ASC, createdAt ASC, sourceKind ASC, sourceId ASC)` 稳定排序：
   - **`advance_receipt`**：`RegisteredFundAdvanceReceipt` 满足 `status = 'confirmed' AND reversedAt IS NULL AND companyOwned IS NULL AND contributorKind <> 'unknown' AND contributorKey IS NOT NULL`；
     - `occurredOn = receivedOn`；
     - `effectivePrincipalYuan = amountYuan - historicalRepaidYuan`（新单 `historicalRepaidYuan` 恒为 `0`，仅对迁移前可能存在的旧存量行兼容扣除，见第 5.6 节）。
   - **`payment_advance`**：`RegisteredPaymentProjectAdvance` 满足 `creditorCompanyId = <companyEntityId>`（仅对 `company:*` 归集键存在）；
     - `occurredOn = chinaDateOnly(execution.paidAt)`；
     - `effectivePrincipalYuan = amountCents / 100`（`DECIMAL(24,4)`）。
2. **保留每笔来源的正式归还申请占额（`formalOccupiedYuan`）**：
   - 对单笔来源 `(sourceKind, sourceId)`，统计其关联的 `RegisteredPrincipalReturnApplication`：
     - `formalPaidYuan = SUM(paidYuan)`；
     - `formalOccupiedYuan = SUM(CASE WHEN status = 'pending' THEN requestedYuan ELSE COALESCE(approvedYuan, 0) END)`；
     - `maxBackfillOffsetYuan = max(0, effectivePrincipalYuan - formalOccupiedYuan)`。
   - 既有在途审批中、已批准待付、已实付的正式归还申请额度优先保留，**绝不被滚动补录抢占或重复核销**。
3. **滚动 FIFO 分配「已归还本金补录池」**：
   - 取该出资方全部 `PrincipalRepaymentBackfillRecord` 中 `status = 'confirmed' AND reversedAt IS NULL` 的金额合计 `totalBackfillRepaidYuan`（同时另算 `pendingBackfillYuan` 仅用于前端待复核提示，**不参与生效抵扣**）；
   - 初始化 `remainingPool = totalBackfillRepaidYuan`，按上述稳定排序依次遍历各 Origin：
     - `backfillAllocatedYuan = min(remainingPool, maxBackfillOffsetYuan)`；
     - `remainingPool -= backfillAllocatedYuan`；
     - 该来源最终指标：
       - `remainingPrincipalYuan = effectivePrincipalYuan - formalPaidYuan - backfillAllocatedYuan`；
       - `availableForFormalApplyYuan = effectivePrincipalYuan - formalOccupiedYuan - backfillAllocatedYuan`（正式归还申请上限）。
   - 遍历结束后，剩余 `excessRepaidYuan = remainingPool`（`>= 0`），即为该出资方的 **「超还 / 待核对差额」**。
4. **出资方维度汇总指标**：
   - `totalPrincipalYuan = SUM(effectivePrincipalYuan)`
   - `totalFormalPaidYuan = SUM(formalPaidYuan)`
   - `totalFormalReservedYuan = SUM(formalOccupiedYuan - formalPaidYuan)`（在途审批中 + 已批待付）
   - `totalBackfillRepaidYuan = SUM(confirmed backfill amountYuan)`
   - `totalBackfillAllocatedYuan = SUM(backfillAllocatedYuan)`
   - `excessRepaidYuan = totalBackfillRepaidYuan - totalBackfillAllocatedYuan`
   - `netRemainingPrincipalYuan = SUM(remainingPrincipalYuan)`（`= max(0, totalPrincipalYuan - totalFormalPaidYuan - totalBackfillRepaidYuan)`，恒 `>= 0`）
   - `totalAvailableForFormalApplyYuan = SUM(availableForFormalApplyYuan)`

### 2.3 并发锁序与防超额数学不变量

引入出资方级锁表 `RegisteredPrincipalContributorLock("contributorKey" TEXT PRIMARY KEY, "writeRevision" BIGINT NOT NULL DEFAULT 1)`，所有相关写事务统一遵守固定加锁顺序（防止死锁）：

1. **先锁出资方**：`INSERT ... ON CONFLICT ("contributorKey") DO UPDATE SET "writeRevision" = "writeRevision" + 1`；
2. **再锁具体来源/单据**：`RegisteredPrincipalReturnSource` / `RegisteredFundAdvanceReceipt` / `PrincipalRepaymentBackfillRecord`；
3. **最后锁资金账户**（仅动余额时）：`RegisteredFundAccount ... FOR UPDATE`。

**数据库触发器 `jg_registered_principal_return_application_check()` 升级要点**：
- 维持既有单笔来源不超额检查：`origin_occupied <= origin_principal`；
- 新增**仅在 `TG_OP = 'INSERT'`（新发起正式归还申请）时**执行的出资方汇总不变量检查：
  $$\sum_{\text{origin} \in C} \text{formalOccupied}(\text{origin}) + \sum_{\text{backfill} \in C,\ \text{confirmed}} \text{amount}(\text{backfill}) \le \sum_{\text{origin} \in C} \text{effectivePrincipal}(\text{origin})$$
  - **关键正确性说明**：当该出资方已有超还差额（`excessRepaidYuan > 0`）时，新发起正式归还申请必定被双端拦截（因为可申请余额为 `0`）；而对**此前已批准/已生效的存量正式申请**在 `UPDATE`（同意、实付、核减、撤回、驳回）时不会增加 `formalOccupied`，因此即使之后新补录了一笔超还，也不影响既有已批申请正常完成实付或核减。

---

## 三、付款渠道三态防错与「第三方代收」规则

### 3.1 付款渠道与余额口径（`paymentChannel` × `openingTreatment`）

| 付款渠道 (`paymentChannel`) | 账户字段 | `anchorAsOfDate` | 日期 vs `latestConfirmed.asOfDate` | 强制口径 (`openingTreatment`) | 余额与来源批次影响 |
| --- | --- | --- | --- | --- | --- |
| **`public_cash`**（公共现金） | `accountId` 必填，`scopeKey = 'public_cash'` | 冻结 `latestConfirmed.asOfDate` | `paidOn < asOfDate` | 锁死 **`included_in_opening`** | 不动余额、不扣来源批次 |
| **`public_cash`**（公共现金） | 同上 | 同上 | `paidOn === asOfDate` | 允许二选一（盘点前 `included_in_opening` / 盘点后 `post_opening_deduct`） | 按所选口径处理 |
| **`public_cash`**（公共现金） | 同上 | 同上 | `paidOn > asOfDate` | 锁死 **`post_opening_deduct`**（余额未知或存在待复核更正时禁用） | 实时扣减公共现金余额并按 `sourceAllocations` 扣减来源批次 |
| **`company`**（启用中我方公司对公户） | `accountId` 必填，`companyEntityId` 必填 | 冻结 `latestConfirmed.asOfDate` | 同上三态 | 同上三态 | `post_opening_deduct` 实时扣减该公司户余额并分摊来源批次 |
| **`external_channel`**（非系统登记渠道 / 历史外部付款） | `accountId = NULL`、`scopeKey = NULL`、`externalChannelLabel` 必填 | `NULL` | 任意不晚于今日的真实日期（`requiredPastChinaDate`） | 锁死 **`included_in_opening`**（严禁选 `post_opening_deduct`） | 永不动任何系统账户余额、不建资金登记行 |

- **通用日期红线**：`paidOn` 严禁填未来日期（按北京时间 `chinaDateOnly()` 校验）。
- **退回重提口径锁定**：
  - 被财务主管退回（`returned`）的单据仅支持原提单出纳修改重提或主动执行「作废放弃（`cancelled`）」；
  - 若退回单原为 `included_in_opening`（系统账户），重提时继续校验 `paidOn <= latestConfirmed.asOfDate`（允许出纳改选 `external_channel` 或调整日期/金额/代收说明）；若实际应为核对日后扣余额实付，须先「作废放弃」再另起新单。
  - 若退回单原为 `post_opening_deduct`（公司对公户，由出纳协助提交待财务主管复核），重提时须保持 `paidOn >= latestConfirmed.asOfDate` 并重新按最新 `expectedRegistrationId` 分摊资金来源批次（复核确认时由财务主管按确认当刻最新有效登记重新核验余额与来源批次后扣款，或由出纳先作废重提）。

### 3.2 实际收款方与「原出资方指定第三方代收」

- 新增字段：
  - `thirdPartyPayeeEnabled BOOLEAN NOT NULL DEFAULT FALSE`
  - `actualPayeeName TEXT`（`thirdPartyPayeeEnabled = FALSE` 时为 `NULL`，展示默认取原出资方名称；`TRUE` 时必填非空）
  - `thirdPartyPayeeBasis TEXT`（`thirdPartyPayeeEnabled = FALSE` 时为 `NULL`；`TRUE` 时必填非空，如“原出资方微信/书面委托付款至某某账号”）
- **账务口径**：
  - 无论是否勾选第三方代收，本单据均严格归集并冲抵 **`contributorKey`（原出资方）** 的待归还本金；
  - 详情页、列表页、付款账户资金明细账与 CSV 导出显式标注：`冲抵出资方：<原出资方>` + `实际收款方：<第三方名称>（原出资方指定代收）` + `代收依据`，便于银行回单户名核对与往来审计。

---

## 四、权限矩阵、5 态状态机、密码确认与冲销红线

沿用统一 5 态状态机：`pending_review | returned | confirmed | reversed | cancelled`，以 `isPublicCashCustodian = roles.includes("comprehensive_director") && currentCustodianId === actorUserId` 判定当前具名在任公共现金保管人：

| 场景 | 公共现金 · 核对日后扣余额 (`post_opening_deduct`) | 公共现金 · 核对日前不动余额 (`included_in_opening`) | 公司对公户（含动/不动余额） | 非系统外部渠道（不动余额） | 生效方式与安全门控 |
| --- | --- | --- | --- | --- | --- |
| **直接生效轨（创建即 `confirmed`）** | 仅 `isPublicCashCustodian` | `isPublicCashCustodian` 或 `finance_director` | `finance_director` | `finance_director` | 一步直生效，**一律强制本人登录密码二次确认** + 幂等键 + 写审计日志 |
| **协助补录复核轨（创建为 `pending_review`）** | 禁止（公共现金动余额须由保管人本人办理） | `finance_staff` 提交 → `finance_director` 复核/退回 | `finance_staff` 提交 → `finance_director` 复核/退回 | `finance_staff` 提交 → `finance_director` 复核/退回 | 财务主管复核通过时扣减余额（若为 `post_opening_deduct` 须强制本人密码二次确认）并生效；退回后原提单出纳可修改重提或作废放弃（`cancelled`） |
| **冲销作废（`confirmed -> reversed`）** | `isPublicCashCustodian` 或 `finance_director` | `isPublicCashCustodian` 或 `finance_director` | `finance_director` | `finance_director` | 移除原制单人限制；**一律强制本人登录密码二次确认** + 写审计日志；自动重算该出资方滚动抵扣 |
| **只读查账与导出** | `finance_accountant`、财务主管、出纳、综合部主管、董事长、总经理、副总经理 | 同左 | 同左 | 同左 | `finance_accountant` 与高管全量只读（写按钮全锁 `false`） |

### 4.1 冲销防错红线

1. **跨「余额核对更正 (`correction`)」冲销拦截**：对 `post_opening_deduct` 补录单，若该笔扣款登记之后同账户已存在 `status = 'confirmed' AND kind = 'correction' AND version > record.registration.version`，Service 与 SQL 触发器双拦截直接冲销回补余额，提示通过余额核对更正处理。
2. **回补原来源批次（`post_opening_deduct` 冲销）**：冲销时必须先确认原扣款涉及的每个来源批次均能映射到最新确认登记中的唯一后代批次，将原扣减金额准确回补到对应后代批次并新建 `kind = 'principal_repayment_backfill_reversal'` 的余额登记（金额精确守恒）。
3. **原借入单冲销联动（D8）**：
   - `FundAccountAdvanceService.reverse()` 维持「存在未终止（`status NOT IN ('rejected', 'withdrawn')`）`RegisteredPrincipalReturnApplication` 时禁止冲销」；
   - **不拦截**仅被 `PrincipalRepaymentBackfillRecord` 滚动冲抵的原借入单冲销；冲销事务先锁 `RegisteredPrincipalContributorLock(contributorKey)` 再锁 `RegisteredPrincipalReturnSource`，完成后该出资方剩余有效补录自动重算顺延。
4. **项目经营总账隔离**：本金归还补录只核销出资方待归还本金与对应资金账户余额，**绝不计入项目成本、收入或营业外收入**（若还款附带利息/资金占用费，仍走费用报销或线下已付补录单列）。

---

## 五、数据库迁移 `#395` 与 P0 技术红线

### 5.1 迁移基线与新建对象（占迁移 `#395`）

衔接当前 `main` 最新迁移 `#394`（`20261214010000_s2_a_db_hardening_and_refresh_family`），新增迁移 **`#395`**（`20261214150000_principal_repayment_backfill_and_rolling_ledger`）：

1. **新建锁表 `RegisteredPrincipalContributorLock`**：
   - `contributorKey TEXT PRIMARY KEY`、`writeRevision BIGINT NOT NULL DEFAULT 1`、`updatedAt TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP`。
   - 授予 `jiangkong_runtime` `SELECT, INSERT, UPDATE`；`jiangkong_backup_reader` `SELECT`。
2. **升级 `RegisteredFundAdvanceReceipt`**：
   - 新增列 `contributorKey TEXT`（并加索引 `(contributorKey, status, receivedOn)`）；
   - 数据回填：为全部存量 `contributorKind <> 'unknown'` 的行按第 2.1 节规则回填 `contributorKey`；
   - 新增/更新约束：对 `status IN ('pending_review', 'returned', 'confirmed')` 且 `openingTreatment = 'included_in_opening'`，仅针对**新创建/重提行**在服务层与新 CHECK/触发器拦截 `contributorKind = 'unknown'`（并对新行强制 `historicalRepaymentStatus = 'unrepaid' AND historicalRepaidYuan = 0`，同时保留既有存量历史行只读兼容不破坏约束）。
3. **新建表 `PrincipalRepaymentBackfillRecord`（主表）与 `PrincipalRepaymentBackfillSourceAllocation`（`post_opening_deduct` 来源分摊子表）**：
   - 主表核心列：`id`, `code (UNIQUE)`, `status (5 态)`, `revision`, `contributorKey`, `contributorKind`, `contributorId`, `contributorNameSnapshot`, `amountYuan DECIMAL(24,4) CHECK (> 0)`, `paidOn (YYYY-MM-DD)`, `paymentChannel ('public_cash' | 'company' | 'external_channel')`, `openingTreatment ('included_in_opening' | 'post_opening_deduct')`, `anchorAsOfDate`, `accountId`, `scopeKey`, `accountNameSnapshot`, `companyEntityId`, `externalChannelLabel`, `thirdPartyPayeeEnabled`, `actualPayeeName`, `thirdPartyPayeeBasis`, `evidenceReference`, `evidenceFileId (UNIQUE REFERENCES FileObject ON DELETE RESTRICT)`, `note`, `custodianUserId`, `registrationId (UNIQUE)`, `reversalRegistrationId (UNIQUE)`, 5 态审计字段 (`createdByUserId`, `confirmedAt/By`, `reviewNote`, `returnedAt/By`, `returnReason`, `cancelledAt/By`, `cancelReason`, `reversedAt/By`, `reversalReason`), `idempotencyKey (UNIQUE)`, `reversalIdempotencyKey (UNIQUE)`, `payloadFingerprint`。
   - 严格表级 CHECK 约束：
     - `paymentChannel` × `accountId/scopeKey/companyEntityId/externalChannelLabel` 互斥一致；
     - `external_channel` 锁死 `openingTreatment = 'included_in_opening' AND anchorAsOfDate IS NULL AND registrationId IS NULL`；
     - 系统账户锁死 `post_opening_deduct => paidOn >= anchorAsOfDate`、`included_in_opening => paidOn <= anchorAsOfDate`；
     - `thirdPartyPayeeEnabled` 与 `actualPayeeName` / `thirdPartyPayeeBasis` 成对非空或同空；
     - 5 态元组完整性检查（与 `NonOperatingIncomeRegistration_state_tuple_check` 同等级别）。
   - 子表 `PrincipalRepaymentBackfillSourceAllocation`：`id`, `backfillId`, `sourceBatchId`, `amountYuan DECIMAL(24,4) CHECK (> 0)`，`UNIQUE (backfillId, sourceBatchId)`。
   - **数据库触发器**：
     - 5 态不可变触发器（`PrincipalRepaymentBackfillRecord_immutable`，严禁 `DELETE` 及终态篡改）；
     - 三态日期守卫（`PrincipalRepaymentBackfillRecord_date_guard`）；
     - 余额扣减守恒与来源分摊核验触发器（`PrincipalRepaymentBackfillRecord_deduct_check`）；
     - 跨 `correction` 冲销拦截与余额回补守恒触发器（`PrincipalRepaymentBackfillRecord_reversal_check`）；
     - 升级 `FundAccountBalanceRegistration_transfer_kind_check`，补充 `principal_repayment_backfill`、`principal_repayment_backfill_reversal`；
     - 升级 `jg_registered_principal_return_application_check()`，按第 2.3 节在 `INSERT` 校验出资方汇总不超额。
4. **权限与安全红线**：
   - `jiangkong_runtime` 仅授 `SELECT, INSERT, UPDATE`（严禁 `DELETE`）；`jiangkong_backup_reader` 仅授 `SELECT`；
   - 同步 S2-A `PermissionGuard`：新 Controller 全量路由显式标注 `@RequireGlobalPositions(...)`，并在 `operational-write-freeze.registry.ts` 登记到 `"finance"` 模块。

### 5.2 5 表私有文件守卫与防孤儿误报

- **严禁修改已 SHA-256 密封的 `jg_file_business_binding_columns()` 或在 `FileObject` 上新增触发器**；
- 沿用 `#367/#379/#385` 独立守卫模式，将 4 张资金凭证表互查触发器（`jg_efb_*`）升级为 **5 表互查**：
  `ProjectCashReturnRegistration`、`OfflinePaidBackfillRecord`、`RegisteredFundAdvanceReceipt`、`NonOperatingIncomeRegistration`、`PrincipalRepaymentBackfillRecord`；
- 同步登记到 `NON_RECEIPT_FILE_BINDINGS`（`file-business-binding.ts`）、`fund-receipt-opening-policy.ts`（重提保留原附件不误判冲突）、`file.service.ts`（下载权限校验）及 `DraftRetentionService`；
- 同步更新 `business-zeroing-policy`、动态门禁链式哈希校验测试及所有受影响的 schema 单测。

### 5.3 路由、缓存与前端治理红线

- **独立顶层 API 路径**：`/principal-repayment-backfills/*`（含 `options`、`evidence-file-uploads`、`:id`、`:id/confirm`、`:id/return`、`:id/resubmit`、`:id/cancel`、`:id/reverse`），**严禁挂 `/fund-accounts/<单段>`** 撞 `read-cache.ts` 1.5 秒缓存；
- **全屏工作页**：新建/修改页（`/资金账户/已归还本金补录/新建`、`/资金账户/已归还本金补录/:id/修改`）与详情页（`/资金账户/已归还本金补录/:id`）统一使用 `JgActionPageShell`，禁止使用抽屉承载长表单；
- **前端硬规矩**：遵守 `*WithCapability` AST 溯源、全站 web-api / page-action manifest 同步、`--jg-*` token 与 TDesign 唯一组件库、严禁将确认密码写入 `localStorage`、对接统一服务端表单草稿箱（`useServerFormDraft`，如适用且不存密码）。

### 5.4 资金明细账与导出同步

- `FundAccountService` 资金明细账按 `accountId` 汇总已确认的 `PrincipalRepaymentBackfillRecord`：
  - `openingTreatment = 'included_in_opening'`（且 `paymentChannel <> 'external_channel'`）：默认折叠展示（`affectsBalance = false, includedInOpening = true`），标注「历史已归还本金（不动余额）」，**绝不计入期间收支小计**；
  - `openingTreatment = 'post_opening_deduct'`：对应 `kind = 'principal_repayment_backfill'` 与冲销 `kind = 'principal_repayment_backfill_reversal'` 完整映射业务类型名称，**严禁跌落为 `"correction"` 被小计吞零**；
  - 明细摘要与 CSV 导出完整展示「冲抵出资方」及第三方代收标注（`实际收款方：XXX（指定代收）`）。

### 5.5 存量线上数据兼容预检（落地前必做）

在编写迁移 `#395` 前，须对生产库执行**只读排查**（确认当前线上 `RegisteredFundAdvanceReceipt` 中是否存在 `historicalRepaymentStatus <> 'unrepaid'` 或 `historicalRepaidYuan > 0` 的存量记录）：
- 若为 **0 条**：直接平滑升级，零存量迁移风险；
- 若存在存量记录：在迁移脚本或受控数据脚本中将其自动转为等额的 `PrincipalRepaymentBackfillRecord`（`paymentChannel = 'external_channel'`, `openingTreatment = 'included_in_opening'`, `status = 'confirmed'`, 注明“系统升级自原接管前已还总额迁移”）并将原行 `historicalRepaidYuan` 归零，确保总待还本金 1 分不差。

---

## 六、可落地开发任务拆解（3 批渐进交付）

建议在 GitHub Issues 下建立 1 个 Epic + 3 个按依赖串行推进的子 Issue（每批独立提 PR、过全量 CI 并盯绿 `main`）：

### 第 1 批（Backend Core & DB）：迁移 `#395`、出资方滚动抵扣引擎与后端全链路
- **验证分档**：`T1`（必跑单元 + 真实 PostgreSQL 16 `jiangkong_runtime` 集成验收 + 动态门禁校验）
- **核心交付**：
  1. 生产只读核查存量 `RegisteredFundAdvanceReceipt` 历史归还数据，定稿迁移 `#395`；
  2. 新增 Prisma Schema 与迁移 `#395`（`RegisteredPrincipalContributorLock`、`PrincipalRepaymentBackfillRecord`、`PrincipalRepaymentBackfillSourceAllocation`、`RegisteredFundAdvanceReceipt.contributorKey` 回填、5 表 `jg_efb_*` 文件守卫、余额登记新 `kind`、触发器与授权）；
  3. 同步 `NON_RECEIPT_FILE_BINDINGS`、`file.service.ts`、`operational-write-freeze.registry.ts`、`business-zeroing-policy` 及动态门禁测试；
  4. 新增共享纯模块 `contributor-rolling-principal.ts`（规范化 `contributorKey` + 确定性 FIFO 滚动抵扣算法）并补全边界单测（多笔合并、跨项目、跨日期先后超还、既有正式申请占额保护、冲销自动顺延）；
  5. 新增 `PrincipalRepaymentBackfillService` & `PrincipalRepaymentBackfillController`（`/principal-repayment-backfills/*`，全套 5 态流转、三态日期与渠道防错、第三方代收、双轨权限与密码二次确认、冲销与跨 `correction` 拦截）；
  6. 升级 `FundAccountAdvanceService`：新建/重提移除旧历史归还三态入参、历史垫资禁止 `unknown` 出资方、新增已有个人/其他出资方联想列表返回、冲销先锁 `RegisteredPrincipalContributorLock` 并放行滚动重算；
  7. 升级 `FundPrincipalReturnService`：按出资方返回汇总卡片 + 逐笔借入/补录/正式申请明细，并在 `apply()` 事务内接入出资方锁与滚动可申请上限校验。
- **验收标准**：
  - PG16 实库测试覆盖：`jiangkong_runtime` 角色全链路 CRUD、并发双提交防超额、跨 `correction` 冲销拦截、5 表文件跨表复用拦截、原借入单冲销后滚动补录自动顺延、第三方代收字段校验与数据库约束拦截。

### 第 2 批（Ledger & Work Items）：资金明细账、CSV 导出与首页/资金页待办聚合
- **验证分档**：`T1`（触及资金账本投影与待办链路）
- **核心交付**：
  1. 升级 `FundAccountService` 资金明细账与 CSV 导出：纳入系统账户的已归还本金补录（`included_in_opening` 折叠不计期间小计，`post_opening_deduct` 与冲销正常计入期间支出并正确映射 `kind`），明示冲抵出资方与第三方代收信息；
  2. 升级 `fund-account-work-items.ts` 与 `me/` 首页待办聚合：将「待财务主管复核的已归还本金补录单」与「被退回待原出纳修改的补录单」接入首页待办与资金账户顶部聚合横幅；
  3. 补齐对应 Jest 单元与集成测试（确保新 `kind` 不跌落 `correction`、不动余额记录不污染期间小计、会计角色全量只读）。
- **依赖**：`Blocked by 第 1 批`

### 第 3 批（Web Admin UI & Living Spec）：前端全屏工作页、出资方汇总视图与活文档同步
- **验证分档**：`T2`（按改动路径以 `pnpm verify:verification-tier:local` 自动计算为准）
- **核心交付**：
  1. 新增 API 模块 `apps/web-admin/src/api/principal-repayment-backfill.api.ts` 及单测；
  2. 新增全屏新建/修改页 `PrincipalRepaymentBackfillFormPage.vue`（`/资金账户/已归还本金补录/新建`、`:id/修改`）：
     - 复用 `useFundAccountOpeningTreatment` 改造支持支出三态（`included_in_opening` / `post_opening_deduct`）+ 「非系统登记渠道/外部付款」切换；
     - 出资方选择（支持我方公司、施工企业、以及个人/其他出资方**已有名称下拉联想 + 新增**）并实时预览该出资方当前借入总额、已还、净待还与提交后预计核销/超还预览；
     - 勾选「原出资方指定第三方代收」展开实际收款方名称与代收依据；
     - 核对日后扣余额时展示付款账户可用资金来源批次分摊；
     - 一步生效场景必填本人密码二次确认（绝不缓存本地）；
  3. 新增全屏详情页 `PrincipalRepaymentBackfillDetailPage.vue`（`/资金账户/已归还本金补录/:id`）：展示完整核对依据、第三方代收信息、私有凭证下载、财务主管复核/退回、原出纳重提/作废放弃、密码二次确认冲销及不可冲销原因提示；
  4. 升级 `FundAdvanceFormPage.vue` & `FundAdvanceDetailPage.vue`：移除新建/重提页旧「历史归还状态 / 接管前已还金额」表单项，历史模式禁止选「出资方待核对」，个人/其他出资方接入已有名称下拉联想（详情页对旧存量有历史已还金额的记录保持只读兼容展示）；
  5. 升级 `FundPrincipalReturns.vue` & `FundAccountsPage.vue`：
     - 「待归还本金」页升级为**按出资方汇总卡片**（累计借入 / 正式已还 / 补录已还 / 超还待核对差额 / 当前净待还）+ 顶部「补录已归还本金」入口 + 展开查看逐笔借入、已归还补录记录（含第三方代收标签）与正式归还申请；
     - 资金账户页顶部待复核/已退回横幅与明细账筛选/标签同步接入；
  6. 同步路由权限守卫、全站 web-api / page-action manifests、Vitest 结构/交互测试、`typecheck`、`lint`、`check:ui`；
  7. 同步更新 [`docs/specs/operating-ledger-and-funds.md`](operating-ledger-and-funds.md)，将本方案沉淀为现行活文档条款。
- **依赖**：`Blocked by 第 2 批`
