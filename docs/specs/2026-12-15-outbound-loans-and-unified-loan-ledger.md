# 对外出借资金与统一借款总台账正式规格与实施拆解

| 项目 | 内容 |
| --- | --- |
| 日期 | 2026-12-15 |
| 决策来源 | 业务所有者 `/grill-me` 11 轮全盘梳理逐项拍板确认 |
| 适用范围 | 对外出借（事前审批放款 / 历史与线下已出借补录）、本金收回与滚动抵扣、合同实付抵扣借款（含跨口袋内部往来）、坏账核销转损失、同人双向往来与显式互抵、统一借款总台账、资金明细账与 `.xlsx` 导出、全站实付权限与统一待办 |
| 变更分档 | **T1**（资金与不可逆：涉及迁移 `#399+`、账户余额守恒与来源批次扣减/入账、往来对象并发锁与滚动 FIFO 抵扣、公司间代付往来联动、项目经营成本投影、独立私有文件守卫、权限与冲销链路） |
| 同步活文档 | 交付合并后同步更新 [`docs/specs/operating-ledger-and-funds.md`](operating-ledger-and-funds.md)、[`docs/specs/approvals-and-notifications.md`](approvals-and-notifications.md) 与 [`docs/specs/organization-roles-and-access.md`](organization-roles-and-access.md) |

---

## 一、全盘边界与 11 项所有者拍板结论

此前系统里与「借钱/还钱」相关的能力分散在三个独立角落，且缺少「对外出借」与全局统一视角：
1. **外部垫资与借款（别人借给我们）**：位于「资金账户」（`2026-12-14` Epic `#783` 已升级为全额录借入 + 出资方跨项目滚动归还补录）；
2. **员工暂支备用金（员工借工作备用金）**：位于「费用与报销工作台」，仅限系统内在职员工，后续靠报销自动冲抵或退回余款；
3. **我方公司间互转借款（自己旗下左右口袋）**：位于「公司互转台账」（V2）。

本次全盘梳理补齐 **「对外出借资金」完整闭环** 与 **「统一借款总台账」**，所有者 11 轮拍板结论如下：

| 编号 | 决策主题 | 最终结论 |
| --- | --- | --- |
| D1 | 业务边界与分工 | **两条出借线各司其职 + 总台账统一汇合**：新建「对外出借」管外部个人、外部单位/合作方、施工企业、包工头/无账号人员及在职员工非报销个人借款；现有「员工暂支备用金」保持独立，专管“后续靠报销自动冲账的工作备用金”；两者与外部借入、公司内部互转在「借款总台账」统一汇总展示。 |
| D2 | 账务定性与项目归属 | 对外出借为**纯资金往来**（借出扣账户余额、记对方欠我本金，**绝不直接计入项目成本，也不自动算作合同已付**）；新建时**关联项目选填**（跟具体项目相关的挂项目方便复盘，公司层面的留空）。 |
| D3 | 新出借事前审批 | 与「垫资归还」完全对齐：**挂具体项目**走 **4 岗并联**（`综合部主管 + 项目经理 + 财务主管 + 总经理/董事长二选一`）；**不挂项目**走 **3 岗并联**（`综合部主管 + 财务主管 + 总经理/董事长二选一`）。放款严格对齐全站实付权限（对公户出纳付/财务主管代办+选填随单银行手续费；公共现金综合部主管付；支持分次/跨口袋放款）。 |
| D4 | 历史与线下已出借补录 | 同步提供**「补录已出借」**通道（支持按原借出全额补录启用前旧账或线下已放款，覆盖公司对公户、公共现金、非系统外部历史渠道）；执行动态余额核对日三态防错与**双轨财务把关**（财务主管/现金保管人密码确认一步生效；出纳提交待主管复核），免走管理层事前审批。 |
| D5 | 本金收回与滚动核销 | 与刚上线的「借入滚动归还」**完全镜像对称**：按同一借款人跨项目按借出时间从早到晚（FIFO）自动滚动抵扣；支持一笔收款冲多笔借出、支持超收挂「超收/待核对差额」供后续补录或新出借自动抵扣；支持对公户/公共现金（核对日三态防错，核对日后加余额建来源批次）与外部渠道；支持「第三方代还」（必填实际付款人与代还依据）；对齐双轨财务把关与密码确认冲销。 |
| D6 | 利息与约定归还日 | **只管本金、不做自动计息**（利息约定写备注/附件，实收利息单独记「营业外收入」）；支持选填**「约定归还日期」**，到期未还清时在台账标红提示已逾期天数。 |
| D7 | 合同实付抵扣借款（操作时机与把关） | **一期做透**：合同付款申请仍按应付总额批，在出纳/财务主管**「登记实际付款」**时勾选抵扣（填写「实际打款 + 抵扣借款」，支持全额抵扣实打 `0 元`）；默认优先匹配与合同签约方同名借款（出纳/财务主管填说明直接办理）；允许**跨名选关联借款人**（如拿包工头个人借款抵劳务公司工程款），跨名必填扣款依据（可选传确认单）并由**财务主管密码确认**（出纳提交待主管复核）。 |
| D8 | 跨口袋抵扣内部往来 | 允许跨口袋抵扣（当初出借口袋 ≠ 现在合同付款口袋）：按 FIFO 自动拆出每笔被冲抵出借单的原出借口袋——若为**甲公司借出、乙公司付合同款抵扣**，系统自动在公司间往来（`InterEntityRelationshipEntry`）记一笔「乙公司欠甲公司」；若原出借为**公共现金**，按全公司统筹留痕记录来源、不强挂单一公司欠条。合同实付若被冲销/更正，抵扣及内部往来同事务联动回滚。 |
| D9 | 坏账核销转损失 | **一期做透**：针对单笔出借的剩余待还本金发起部分或全额坏账核销，必填核销原因（附件选填）；必经并联审批（挂项目 4 岗、不挂项目 3 岗，必经财务主管与总经理/董事长二选一）；通过后**不动账户余额**、扣减待还本金，损失按原出借归属自动入账（挂项目的计入该项目经营成本/坏账损失，未挂项目的计入公司日常损失）；日后追回记为「营业外收入」。 |
| D10 | 统一借款总台账与双向往来互抵 | 资金模块下新增独立菜单**「借款总台账」**：顶部大卡片分列「应收借款总额（对外出借 + 员工暂支）」与「应付借入总额（外部垫资借入）」；下方 4 个 Tab（① 别人欠我们、② 员工欠我们、③ 我们欠别人、④ 公司内部互转借款单独隔离不混入对外总额）。同人既有借入又有借出时**默认严格独立、绝不静默自动冲抵**，总台账醒目提示双向往来与参考净差额；并支持**「显式双向互抵」**（不动余额，必填依据/选传确认单，**财务主管单岗密码确认一步生效**，出纳提交待主管复核，支持冲销留痕）。 |
| D11 | 发起与查看权限矩阵 | **发起新对外出借申请**：`comprehensive_director`、`comprehensive_staff`、`finance_director`、`finance_staff`、`project_manager`（项目经理仅限发起关联自己负责项目的出借）；普通员工不开放。**查看借款总台账**：仅限 `chairman`、`general_manager`、`deputy_general_manager`、`finance_director`、`finance_staff`、`finance_accountant`（只读）、`comprehensive_director`（项目经理与普通员工不可见全局借贷隐私，仅在审批中心看与自己相关单据）。 |

---

## 二、领域模型与双边滚动抵扣数学公理

### 2.1 统一往来对象归集键（`counterpartyKey` 与 `contributorKey` 同源）

为确保同一个人/单位在「借入（垫资与借款）」与「借出（对外出借）」之间实现 100% 精准配对与双向往来识别，**对外出借完全复用 `packages/shared-domain/src/contributor-rolling-principal.ts` 的名称规范化函数 `normalizeContributorName(raw)`**，生成统一归集键：

- **借款人类型（`borrowerKind`）与归集键规则**：
  - `company`（我方公司以外的外部往来公司/合作单位，关联 `BusinessParty` 或规范化名称）：若关联 `BusinessParty`，用 `business_party:<businessPartyId>`（或按既有名录与 `construction_enterprise` 统一口径：施工企业 `construction_enterprise:<businessPartyId>`，一般外部单位 `other:<normalizeContributorName(name)>` 或统一外部单位键——**关键约束：须与 `RegisteredFundAdvanceReceipt.contributorKey` 保持同一命名空间**，具体映射如下）：
    - `construction_enterprise`（施工企业 / 关联施工单位）：`construction_enterprise:<businessPartyId>`
    - `person`（外部个人、包工头、无账号人员，以及选择「在职员工个人借款」时）：`person:<normalizeContributorName(name)>`（若选择的是系统内在职员工，额外持久化 `borrowerUserId` 便于身份核验与个人记录追溯，归集键仍走 `person:<规范化姓名>`，与该员工若曾以个人身份垫资借入时的 `contributorKey` 自然对齐）
    - `other`（外部合作公司、分包商、供应商、其他外部单位）：`other:<normalizeContributorName(name)>`（可选关联 `businessPartyId` 便于合同实付同名匹配，名称下拉联想合并已有往来单位与已录入对外出借/借入对象，防止同名写重拆账）
- **禁止对象**：我方旗下启用中公司（`CompanyEntity`）之间互相借钱一律继续走「公司互转台账 V2（`loan`）」，在对外出借新建页予以明确引导和拦截，防止左右口袋混入对外应收总额。

### 2.2 对外出借滚动往来池计算公理（与 `#783` 借入池严格镜像）

同样采用**确定性投影、零脏快照**原则，在统一往来对象锁下对同一 `counterpartyKey` 计算每笔出借与汇总状态：

1. **收集该借款人全部有效出借来源（Outbound Origins）**，按 `(occurredOn ASC, createdAt ASC, originKind ASC, originId ASC)` 稳定排序：
   - **路径 A · 审批通过后的正式放款（`approved_disbursement`）**：每笔 `OutboundLoanDisbursement`（`status = 'confirmed' AND reversedAt IS NULL`，由已审批通过的 `OutboundLoan` 产生，支持一笔出借申请分次/跨口袋放款）；
     - `occurredOn = paidOn`（实际放款日期），`principalYuan = amountYuan`，携带 `projectId`（继承自主申请）与 `fundingChannel / companyEntityId / accountId`（用于跨口袋抵扣精确溯源）。
   - **路径 B · 历史/线下已出借补录（`backfill_loan`）**：`OutboundLoan` 满足 `entryMode = 'backfill' AND status = 'confirmed' AND reversedAt IS NULL`；
     - `occurredOn = disbursedOn`，`principalYuan = amountYuan`，携带 `projectId` 与 `fundingChannel / companyEntityId / accountId`。
2. **先扣除单笔出借专属核销（坏账核销 & 在途坏账占额）**：
   - 坏账核销针对具体出借来源（`OutboundLoanWriteOff`，关联单笔 `originId`）：
     - `confirmedWriteOffYuan = SUM(amountYuan WHERE status = 'approved')`；
     - `pendingWriteOffYuan = SUM(amountYuan WHERE status = 'approval_pending')`；
     - 该来源的**有效可收回本金**：`collectiblePrincipalYuan = principalYuan - confirmedWriteOffYuan`（坏账一经终审通过，永久退出待收回本金池）；
     - 审批中的坏账申请保留 `pendingWriteOffYuan` 作为防并发超额核销锁（防止同一笔出借同时被重复发起坏账审批，或在坏账审批期间被误当作可核销余额）。
3. **汇总该借款人的「有效减债池（Reduction Pool）」并按 FIFO 自动抵扣**：
   - 减债池由三类已确认且未冲销（`status = 'confirmed' AND reversedAt IS NULL`）的正向核销构成，均按稳定时间序 `(occurredOn ASC, createdAt ASC, kind ASC, id ASC)` 追踪（供跨口袋抵扣归属追溯）：
     1. **直接收回本金**（`OutboundLoanRepayment`）：现金/银行收款、第三方代还、历史外部已收回；
     2. **合同实付抵扣借款**（`PaymentExecutionOutboundLoanOffset`）：出纳/财务主管在合同实付中勾选抵扣的生效记录；
     3. **同人双向显式互抵**（`LoanBilateralOffsetRecord`）：财务主管密码确认生效的双向互抵记录（在借出侧作为减债入池；在借入侧同步等价注入「已归还本金池」参与 `#783` FIFO 计算！）。
   - 计算每笔来源的 FIFO 抵扣额与剩余待还本金：
     - 令 `remainingPool = totalConfirmedRepaidYuan + totalConfirmedContractOffsetYuan + totalConfirmedBilateralOffsetYuan`；
     - 依次遍历各 Origin：
       - `allocatedReductionYuan = min(remainingPool, collectiblePrincipalYuan)`；
       - `remainingPool -= allocatedReductionYuan`；
       - `remainingPrincipalYuan = collectiblePrincipalYuan - allocatedReductionYuan`；
       - `availableForWriteOffYuan = max(0, remainingPrincipalYuan - pendingWriteOffYuan)`（新发起坏账核销的额度上限）。
   - 遍历结束后，剩余 `excessReceivedYuan = remainingPool`（`>= 0`）即为该借款人的**「超收 / 待核对差额」**，后续补录更早历史借出或发生新出借时，不限日期先后自动优先抵扣。
4. **逾期状态计算（纯函数，按北京时间 `chinaDateOnly()`）**：
   - 对单笔 `OutboundLoan`（含审批放款主单与补录单），若设置了 `expectedRepayOn` 且该单名下关联来源仍有 `remainingPrincipalYuan > 0` 且 `todayShanghai > expectedRepayOn`：
     - `isOverdue = true`，`overdueDays = diffDays(todayShanghai, expectedRepayOn)`（台账标红展示「已逾期 X 天」）。
5. **跨口袋合同实付抵扣的精确来源拆分**：
   - 当某笔合同实付发生 `offsetAmountYuan` 时，在事务锁内按当前确定性 FIFO 模拟消费顺序，精确得出本次 `offsetAmountYuan` 依次冲掉了哪些 Origin 及各自冲抵金额 `[(originId, fundingChannel, sourceCompanyEntityId, sliceYuan)]`（并持久化为 `PaymentExecutionOutboundLoanOffsetSlice` 快照，保证未来即便新增/冲销其他单据，当时生成的公司间往来金额仍可精确追溯与原样回滚！）：
     - 若 `fundingChannel === 'company'` 且 `sourceCompanyEntityId !== paymentExecution.companyEntityIdSnapshot`：按每个不同 `sourceCompanyEntityId` 汇总，同事务生成 `confirmed` 状态的 `InterEntityRelationshipEntry`（`originalDebtorCompanyId = paymentExecution.companyEntityIdSnapshot`，`creditorCompanyId = sourceCompanyEntityId`，`amountCents = sliceCents`，标注“合同实付抵扣跨公司对外出借自动形成”）；
     - 若 `fundingChannel === 'public_cash'` 或 `fundingChannel === 'external_channel'` 或同公司：不生成公司间欠条，仅在明细与快照中留痕标注原出借口袋。

### 2.3 统一并发锁序与数学不变量（零死锁保障）

直接复用现有锁表 **`RegisteredPrincipalContributorLock(contributorKey TEXT PRIMARY KEY, writeRevision BIGINT)`** 作为全系统统一的「往来对象级并发锁」（覆盖借入与借出双边，同一个往来对象只有一把锁，彻底消除双边互抵的 AB-BA 死锁风险）。

所有写事务严格遵守固定加锁顺序：
1. **锁往来对象**：`INSERT INTO "RegisteredPrincipalContributorLock" ("contributorKey") VALUES ($1) ON CONFLICT ("contributorKey") DO UPDATE SET "writeRevision" = "writeRevision" + 1`；
2. **锁具体单据**：按表序锁 `OutboundLoan` / `OutboundLoanDisbursement` / `OutboundLoanRepayment` / `OutboundLoanWriteOff` / `LoanBilateralOffsetRecord` / `PaymentRequest` / `RegisteredPrincipalReturnSource`；
3. **锁资金账户（仅动余额时）**：按 `accountId ASC` 升序执行 `SELECT ... FROM "RegisteredFundAccount" WHERE id = ANY($1) ORDER BY id ASC FOR UPDATE`。

**核心数学不变量（服务层 + SQL 触发器双护栏）**：
1. 任何单笔 `OutboundLoanDisbursement` 累计放款总额 `<= OutboundLoan.approvedAmountYuan`（已审批通过总额，允许分次、跨口袋放款但禁止超额放款）；
2. 任何单笔坏账核销 `OutboundLoanWriteOff` 发起时 `amountYuan <= availableForWriteOffYuan`；
3. 任何合同实付抵扣 `PaymentExecutionOutboundLoanOffset` 生效时：`cashPaidYuan + offsetAmountYuan <= PaymentRequest 剩余可付净余额`，且 `offsetAmountYuan <= 该借款人当前净待还本金（netRemainingPrincipalYuan）`（不允许靠合同抵扣把借款人抵成负数/超收！）；
4. 任何双向显式互抵 `LoanBilateralOffsetRecord` 生效时：`offsetYuan <= min(该对象借出净待还本金, 该对象借入可抵扣剩余本金)`，其中借入侧必须扣除在途正式归还申请占额（与 `#783` 触发器保持完全一致，确保不会把借入侧抵成负余额或挤占已批正式归还申请）；
5. 动余额操作严守单账户余额守恒（`beforeBalance ± amount = afterBalance`）与跨 `correction` 余额核对更正冲销硬拦截。

---

## 三、五大业务链路详细规则

### 3.1 新对外出借（事前审批 → 放款执行）

- **发起权限**：`comprehensive_director`、`comprehensive_staff`、`finance_director`、`finance_staff`、`project_manager`（项目经理仅限选择自己具有有效项目权限的项目，不可发起无项目公司级出借）。
- **核心字段**：
  - 借款人类型（外部个人/包工头、外部单位/合作方、施工企业、在职员工非报销个人借款）与名称（个人/其他支持已有名称下拉联想，选施工企业/外部往来单位可关联主数据，选在职员工绑定 `borrowerUserId`）；
  - 关联项目（选填，不填表示为「公司层面出借」）；
  - 出借金额（元，`> 0`）、借款事由（必填）、预计放款渠道偏好（公司对公户 / 公共现金，供放款待办路由，允许实付时跨口袋）、约定归还日期（选填）、利息/补充说明（选填）、借款协议/借条附件（选填，支持放款后补传）。
- **并联审批矩阵**（接入现有 `ApprovalEngine`，支持签名冻结、转审、委托、撤回、驳回重提、自审原因+密码）：
  - 挂具体项目：`comprehensive_director` + `project_manager` + `finance_director` + `chairman / general_manager`（OR-sign）；
  - 未挂项目：`comprehensive_director` + `finance_director` + `chairman / general_manager`（OR-sign）。
- **放款执行（纳入全站实付第 7 类硬边界）**：
  - 审批全通过后进入 `approved_pending_disbursement`，按预期放款渠道同步推送实付待办与短信（对公户仅推 `finance_staff`，公共现金仅推在任 `comprehensive_director`）；
  - 复用 `assertPaymentExecutionAuthority`：对公户由 `finance_staff` 办理、`finance_director` 填 `directorProxyReason` + 密码兜底代办，支持选填**随单银行手续费**（复用 `#787` `BankFeeRegistration`，只扣我方转出对公户余额，绝不计入对方借款本金）；公共现金仅限在任 `comprehensive_director` 办理；
  - 支持分次放款与跨口袋放款，每次放款校验动态核对日三态（核对日后 `post_opening_deduct` 实时扣减余额并分摊来源批次；新建 `kind = 'outbound_loan_disbursement'` 余额登记；严禁未来日期），支持实付凭证后补。

### 3.2 历史与线下已出借补录（免事前审批，双轨财务把关）

- 适用场景：系统启用前已借出的旧账，或极特殊紧急情况线下已放款的对外出借（按原借出全额补录，已收回部分统一走 3.3 节「收回本金登记」逐笔补录核销）。
- **放款渠道 × 动态核对日三态防错**（与 `#783` 已归还本金补录完全对称）：
  - `public_cash` / 启用中 `company`：按目标账户最新已确认平衡登记 `latestConfirmed.asOfDate` 动态锁死（早于锁死 `included_in_opening` 不动余额；同日二选一；晚于锁死 `post_opening_deduct` 实时扣余额并分摊来源批次，余额未知或有待复核更正时禁用实扣）；
  - `external_channel`（非系统登记渠道 / 历史外部出款）：必填渠道说明，锁死 `included_in_opening` 永不动系统余额；
  - 核对文字依据必填，借条/回单附件选填；支持选填关联项目与约定归还日期。
- **双轨权限与 5 态流转**（`pending_review | returned | confirmed | reversed | cancelled`）：
  - 公共现金核对日后扣余额（`post_opening_deduct`）：仅限在任 `comprehensive_director` 密码确认一步生效；
  - 公共现金核对日前不动余额：`comprehensive_director` 或 `finance_director` 密码确认一步生效；`finance_staff` 提交进 `pending_review` 待 `finance_director` 复核/退回；
  - 公司对公户（含动/不动余额）与外部渠道：`finance_director` 密码确认一步生效（动余额支持选填随单银行手续费）；`finance_staff` 提交待 `finance_director` 复核/退回；
  - **冲销**：`finance_director`（公共现金含在任 `comprehensive_director`）密码二次确认可冲销（存在未终止坏账审批、生效合同实付抵扣切片时拦截并提示先处理联动单据；跨 `correction` 余额更正硬拦截；若仅被滚动收款冲抵则放行冲销并自动顺延重算）。

### 3.3 收回出借本金（滚动 FIFO 抵扣 + 第三方代还）

- **全屏工作页**（`/借款总台账/收回本金/新建`、`:id/修改`、`:id`），采用统一 5 态状态机：
  - 选择借款人（提供已有借款人下拉联想并实时预览：累计借出、已收回、合同抵扣、双向互抵、坏账核销、当前净待还、本次提交后预计核销/超收结果）；
  - 填收回金额（元，`> 0`）、收款日期（禁未来日期）、核对文字依据（必填）、回单附件（选填）；
  - **收款渠道三态防错**：
    - `public_cash` / 启用中 `company`：早于 `latestConfirmed.asOfDate` 锁死 `included_in_opening`（不动余额）；同日二选一；晚于锁死 `post_opening_add`（实时增加账户余额并新建 `FundAccountSourceBatch`：挂明确单一项目且按实归属或无项目写 `'pending'` 统筹池，余额登记 `kind = 'outbound_loan_repayment'`）；
    - `external_channel`（历史外部已收回）：锁死 `included_in_opening`，不动余额；
  - **第三方代还**：可选勾选「由第三方代为归还」，勾选后必填「实际付款人/单位名称（`actualPayerName`）」与「代还依据（`thirdPartyPayerBasis`）」，资金流与对账单明示实际打款方，往来账仍精确冲抵原借款人 `counterpartyKey`；
  - **权限与冲销**：对齐双轨财务把关（公共现金核对日后加余额仅限在任 `comprehensive_director` 密码确认；其余渠道 `finance_director` 密码确认一步生效、`finance_staff` 提交待主管复核）；冲销时校验对应新建来源批次未被后续付款占用且未跨 `correction` 余额更正，回扣余额并新建 `kind = 'outbound_loan_repayment_reversal'` 登记，滚动池自动重算。

### 3.4 合同工程款实付抵扣借款（实付环节触发）

- **入口与交互**：在现有「合同付款详情 → 登记实际付款」表单内新增选填折叠区 **「同时抵扣对外出借借款」**：
  - 表单计算公式：`本次冲抵合同应付总额 = 实际对外打款金额（>= 0） + 抵扣对外出借金额（>= 0）`，两者之和必须 `> 0` 且 `<= 合同付款申请剩余可付净余额`；
  - **全额抵扣支持**：允许 `实际对外打款金额 = 0`、`抵扣对外出借金额 > 0`（此时不扣任何银行/现金账户余额，不需要选付款来源批次，但须按规则填抵扣说明与依据；付款主体默认继承合同归属公司或选定承担公司以判定跨公司往来）；
  - **默认同名匹配 + 跨名把关**：
    - 系统自动按合同签约方匹配同名且仍有净待还余额的借款人并高亮推荐；
    - **同名抵扣**：出纳（`finance_staff`）或财务主管（`finance_director`）填写抵扣说明即可直接完成实付（公共现金实付仍由在任 `comprehensive_director` 办理）；
    - **跨名抵扣**（勾选「抵扣关联方/其他借款人」）：必填「跨名扣款依据（`crossPartyBasis`）」，可选上传对方书面扣款确认单（`crossPartyEvidenceFileId`）；若由财务主管本人办理须输入登录密码二次确认一步生效；若由出纳办理，提交为「待财务主管复核的跨名抵扣实付」（或入口提示由财务主管直接复核生效，避免半成品动余额后再退回造成复杂回滚——**推荐一期落地策略：当勾选跨名抵扣时，出纳可先保存草稿/发起复核请求待财务主管在实付确认页密码确认一步原子落账，或由财务主管直接代办落账，保证“余额扣减 + 合同已付 + 借款冲抵 + 公司间往来”单事务原子完成，绝不产生半生效中间态！**）；
  - **跨口袋公司间往来与冲销回滚**：
    - 同事务写入 `PaymentExecutionOutboundLoanOffset` + FIFO 切片明细 `PaymentExecutionOutboundLoanOffsetSlice`；
    - 切片中凡 `fundingChannel = 'company' AND sourceCompanyEntityId <> execution.companyEntityIdSnapshot` 的，自动聚合写入对应 `InterEntityRelationshipEntry`；
    - 当该笔 `PaymentExecution` 走统一财务更正/冲销时，若涉及抵扣金额变动或整单撤销，同事务冲销对应抵扣记录与关联 `InterEntityRelationshipEntry` 并重算借款人 FIFO 余额。

### 3.5 坏账核销与同人双向显式互抵

1. **坏账核销（`OutboundLoanWriteOff`）**：
   - 发起人：`finance_director`、`finance_staff`、`comprehensive_director`；
   - 标的：针对具体一笔已生效且有剩余可核销本金的出借来源（`OutboundLoanDisbursement` 或 `backfill` 型 `OutboundLoan`），输入拟核销金额（`0 < amount <= availableForWriteOffYuan`）、核销原因（必填）、佐证材料（选填，如和解书/法院裁定/失联证明）；
   - 并联审批：挂项目走 4 岗并联（`comprehensive_director + project_manager + finance_director + chairman/general_manager`），不挂项目走 3 岗并联（`comprehensive_director + finance_director + chairman/general_manager`）；
   - 生效账务落点（审批全通过瞬间同事务执行，不动任何资金账户余额）：
     - 若原出借挂了具体项目（`projectId IS NOT NULL`）：写入 `OperatingFact`（`factType = 'outbound_loan_write_off'`）+ `OperatingImpactEntry`（`impactKind = 'confirmed_cost'`, `costCategoryCode = 'bad_debt_loss'`），遵守三层口径——原出借由我方公司出款时归属该项目 + 该公司分账，原出借由公共现金出款时仅归属项目合并成本（`subjectKind = 'project_public_cash'` / `costBearingCompanyEntityId = null`），外部渠道历史旧账若无指定公司亦仅计项目合并成本；
     - 若原出借未挂项目（`projectId IS NULL`）：归集至「公司日常 / 坏账损失」报表统计，**绝不写入 `OperatingImpactEntry` 或污染任何项目成本**；
   - **坏账追回**：已核销的出借不再恢复借出本金，日后万一追回款项直接登记为「营业外收入」（注明“追回原坏账单号 XXX”），天然遵循既有营业外收入记法 B。

2. **同人双向显式互抵（`LoanBilateralOffsetRecord`）**：
   - 适用对象：同一 `counterpartyKey` 下同时存在「对外出借净待还本金 `> 0`」与「外部垫资借入可抵扣剩余本金 `> 0`」；
   - 5 态流转（`pending_review | returned | confirmed | reversed | cancelled`）：
     - 金额上限校验：`0 < amountYuan <= min(outboundNetRemainingYuan, inboundAvailableForOffsetYuan)`；
     - 必填互抵依据（`basisText`），选填双方对账/互抵确认单附件（`evidenceFileId`）；
     - **权限**：`finance_director` 输入本人登录密码二次确认一步生效；`finance_staff` 可提交进入 `pending_review` 待 `finance_director` 复核（密码确认生效）或退回；高管与会计只读；
     - **生效效果**：不动任何资金账户余额；同时注入借出侧「减债池」与借入侧「已归还本金池」（两头分别按各自 FIFO 自动抵扣，借入侧遵循 `#783` 不挤占已有正式归还申请占额的规则）；
     - **冲销**：`finance_director` 密码二次确认可冲销（前提：冲销后不会导致借入侧既有在途/已批正式归还申请超额，且不会导致借出侧既有坏账核销超额），冲销后双边 FIFO 自动重算恢复。

---

## 四、统一借款总台账与资金明细账联动

### 4.1 独立一级入口「借款总台账」（`/借款总台账`）

- 归属「资金管理」导航分组，仅对核心管理与资金岗可见（`chairman`、`general_manager`、`deputy_general_manager`、`finance_director`、`finance_staff`、`finance_accountant`、`comprehensive_director`）。
- **顶部总览指标区**（严格分离对外债权债务与内部互转）：
  1. **应收借款总额** = 对外出借净待还本金 + 员工暂支未清余额（细分展示两项，并醒目标注**已逾期笔数与逾期金额**）；
  2. **应付借入总额** = 外部垫资与借款净待还本金（含超还待核对差额提示）；
  3. **双向往来快捷提示条**：当存在同一 `counterpartyKey` 同时出现在借入与借出两端且双方余额均 `> 0` 时，展示「有 N 位往来对象存在双向借贷」快捷入口，点开可见「对方欠我们 / 我们欠对方 / 参考净差额」并直达「发起双向互抵」。
- **四个主 Tab + 快捷操作区**：
  1. **别人欠我们（对外出借）**：支持「按借款人汇总」与「按单据明细」双视图切换；展示逾期天数红标、累计借出、已收回、合同抵扣、双向互抵、坏账核销、超收差额、当前净待还；顶部快捷按钮「发起对外出借」「补录已出借」「登记收回本金」；
  2. **员工欠我们（暂支备用金）**：聚合展示现有 `ExpenseClaim(claimType='loan')` 未清与历史台账（累计放款、报销已冲抵、已退回、在途报销占用、当前余额），点击直达原费用与报销详情页办理；
  3. **我们欠别人（外部垫资借入）**：聚合现有 `#783` 按出资方汇总视图（累计借入、正式已还、补录已还、双向互抵、超还差额、当前净待还），快捷跳转「登记垫资与借款」「补录已归还本金」「发起归还申请」；
  4. **公司内部互转借款**：单独隔离展示 `CompanyTransfer(category='loan' / 'repayment')` 的我方旗下公司间借款调剂余额与流水，醒目标明“公司内部左右口袋往来，不计入上方对外应收/应付总额”，点击直达 `/公司互转台账`。

### 4.2 资金明细账、`.xlsx` 导出与统一待办

- **资金账户明细账与 `exceljs` `.xlsx` 导出**（`FundAccountService` + `fund-account-ledger-excel.ts`）：
  - 新增 4 类流水 `kind` 完整映射（严禁跌落为 `correction`）：
    - `outbound_loan_disbursement`（对外出借放款，期间支出）
    - `outbound_loan_disbursement_reversal`（对外出借冲销回补，期间收入/冲回）
    - `outbound_loan_repayment`（对外出借收回本金，期间收入）
    - `outbound_loan_repayment_reversal`（对外出借收回本金冲销，期间支出/冲回）
  - 历史补录的 `included_in_opening` 记录（非 `external_channel`）在对应账户明细账默认折叠展示（`affectsBalance = false, includedInOpening = true`），**绝不污染期间收支小计**；
  - 摘要完整展示借款人姓名/单位、第三方代还标注（`实际付款方：XXX（第三方代还）`）及跳转链接（直达 `/借款总台账/...`）。
- **首页待办、铃铛与资金页横幅**（`me/` & `fund-account-work-items.ts` & 短信路由）：
  - 新对外出借审批、坏账核销审批 → 走现有审批中心待办与工作日 `09:30 / 14:30` 汇总短信；
  - 新对外出借已批待放款 → 按全站实付收口口径推送 `finance_staff`（对公户）或 `comprehensive_director`（公共现金）；
  - 待复核/被退回的「补录已出借」「收回本金」「双向显式互抵」单据 → 聚合至首页待办与借款总台账顶部横幅。

---

## 五、数据库迁移与 P0 安全技术红线

### 5.1 迁移规划（衔接当前基线 `#398` → 新增 `#399` / `#400`）

1. **核心表结构**：
   - `OutboundLoan`（对外出借主单，区分 `entryMode: 'approval' | 'backfill'`；含 `counterpartyKey`、`borrowerKind`、`borrowerNameSnapshot`、`borrowerBusinessPartyId`、`borrowerUserId`、`projectId`、`amountYuan`、`expectedRepayOn`、`reason`、`note`、审批字段或补录 5 态/三态/账户/渠道字段、附件 `evidenceFileId` 等）；
   - `OutboundLoanDisbursement`（审批型对外出借的分次实际放款记录，关联 `FundAccountBalanceRegistration` 与来源分摊子表 `OutboundLoanDisbursementSourceAllocation`，以及补录扣余额共用/独立来源分摊子表 `OutboundLoanBackfillSourceAllocation`）；
   - `OutboundLoanRepayment`（收回本金登记主表，5 态 + 三态日期防错 + 渠道 + 第三方代还字段 + 关联入账 `registrationId` / `sourceBatchId` / `reversalRegistrationId`）；
   - `PaymentExecutionOutboundLoanOffset` & `PaymentExecutionOutboundLoanOffsetSlice`（合同实付抵扣主表与 FIFO 跨口袋拆分快照，关联 `PaymentExecution` 与生成的 `InterEntityRelationshipEntry`）；
   - `OutboundLoanWriteOff`（坏账核销申请与审批结果，关联单笔出借来源及生效后写入的 `OperatingFact` ID）；
   - `LoanBilateralOffsetRecord`（同人借入借出显式双向互抵主表，5 态 + 密码确认审计 + 冲销字段）。
2. **表级约束与数据库触发器**：
   - 扩展 `FundAccountBalanceRegistration_transfer_kind_check`，在完整保留 `#398` 既有全部 `kind` 基础上补充 4 个 `outbound_loan_*` `kind`；
   - 为各新建资金单据表配置 5 态不可变触发器（严禁 `DELETE` 及终态篡改）、三态日期守卫触发器、余额守恒与来源批次核验触发器、跨 `correction` 冲销拦截触发器；
   - 升级 `jg_registered_principal_return_application_check()`，将已确认的 `LoanBilateralOffsetRecord` 计入借入侧已抵扣池，确保数据库底层同样锁死借入不超还；
   - 角色最小权限：`jiangkong_runtime` 仅授 `SELECT, INSERT, UPDATE`（严禁 `DELETE`）；`jiangkong_backup_reader` 仅授 `SELECT`；
   - 同步 S2-A `PermissionGuard`（全部新路由显式 `@RequireGlobalPositions(...)` / 项目权校验）及 `operational-write-freeze.registry.ts`（登记至 `"finance"` 模块）。

### 5.2 私有文件守卫与前端治理红线

- **严禁修改已 SHA-256 密封的 `jg_file_business_binding_columns()` 或在 `FileObject` 上新增触发器**；
- 沿用 `#398` 独立 `jg_efb_*` 互查守卫模式，为新表全部凭证/依据文件列（`OutboundLoan.evidenceFileId`、`OutboundLoanDisbursement.voucherFileId`、`OutboundLoanRepayment.evidenceFileId`、`PaymentExecutionOutboundLoanOffset.crossPartyEvidenceFileId`、`OutboundLoanWriteOff.evidenceFileId`、`LoanBilateralOffsetRecord.evidenceFileId`）建立独立跨表防复用守卫，并同步登记至 `NON_RECEIPT_FILE_BINDINGS`（`file-business-binding.ts`）、`fund-receipt-opening-policy.ts`、`file.service.ts`、`DraftRetentionService` 及 `business-zeroing-policy`；
- **独立顶层 API 路径**：`/outbound-loans/*`、`/outbound-loan-repayments/*`、`/outbound-loan-write-offs/*`、`/loan-bilateral-offsets/*`、`/loan-ledgers/*`（绝不挂 `/fund-accounts/<单段>` 撞 1.5s 读缓存）；
- **全屏工作页规范**：所有长表单（发起对外出借、补录已出借、登记收回本金、坏账核销、双向互抵）与详情页统一使用 `JgActionPageShell` + TDesign + `--jg-*` token；严禁将二次确认密码写入 `localStorage` 或草稿箱；同步全站 web-api / page-action manifests 与 `*WithCapability` 溯源检查。

---

## 六、分阶段实施拆解计划（4 批渐进交付，每批独立合入并盯绿 `main`）

本需求属于 **T1 资金核心工程**，建议在 GitHub Issues 下建立 1 个 Epic + 4 个按依赖串行推进的子阶段，每批小步提交、全量实库集成测试验绿后再推进下一批：

### 第 1 批（核心底座与出借/收款闭环 · Backend & DB · `T1`）
- **目标**：打通对外出借的“审批放款 + 历史补录 + 收回本金 + 滚动 FIFO 引擎 + 资金明细账联动”。
- **核心交付**：
  1. 新增迁移 `#399`：创建 `OutboundLoan`、`OutboundLoanDisbursement`、`OutboundLoanDisbursementSourceAllocation`、`OutboundLoanBackfillSourceAllocation`、`OutboundLoanRepayment`，扩展 `FundAccountBalanceRegistration_transfer_kind_check`，部署触发器、独立 `jg_efb_*` 文件守卫与最小权限授权；
  2. 新增共享纯模块 `packages/shared-domain/src/outbound-loan-rolling-ledger.ts`（复用 `normalizeContributorName`、实现确定性 FIFO 滚动抵扣、逾期天数计算与超收差额纯函数，配齐单元测试与属性测试）；
  3. 后端服务与接口：
     - `/outbound-loans/*`（事前审批发起/撤回/重提、并联审批回调、纳入第 7 类实付权限的放款执行含随单银行手续费、补录 5 态双轨流转与密码确认冲销）；
     - `/outbound-loan-repayments/*`（收回本金 5 态双轨流转、三态防错、第三方代还、跨 `correction` 冲销拦截）；
  4. 接入 `FundAccountService` 资金明细账、`fund-account-ledger-excel.ts` `.xlsx` 导出、`fund-account-work-items.ts`、`me/` 首页待办与全站实付短信路由。
- **验收门禁**：PG16 `jiangkong_runtime` 真实数据库集成测试全过（并发双放款不超批额、核对日三态约束、跨 `correction` 冲销拦截、私有文件防跨表复用、对公户/公共现金实付权限 403 边界、随单手续费隔离）。

### 第 2 批（三大硬核联动：合同实付抵扣 + 坏账核销 + 双向互抵 · Backend & DB · `T1`）
- **目标**：落地一期全部跨模块账务联动，做到账面 100% 自洽可追溯、可冲销回滚。
- **核心交付**：
  1. 新增迁移 `#400`：创建 `PaymentExecutionOutboundLoanOffset`、`PaymentExecutionOutboundLoanOffsetSlice`、`OutboundLoanWriteOff`、`LoanBilateralOffsetRecord`，升级 `jg_registered_principal_return_application_check()` 纳入双向互抵池，补齐新表触发器与文件守卫；
  2. 升级 `PaymentExecutionService`：登记合同实付支持「实际打款 + 抵扣借款」（含实打 `0 元` 全额抵扣）、默认同名优先、跨名依据与财务主管密码确认把关、FIFO 切片精确拆分并自动生成跨公司 `InterEntityRelationshipEntry`、合同实付更正/冲销同事务回滚抵扣与内部往来；
  3. 新增 `OutboundLoanWriteOffService`（`/outbound-loan-write-offs/*`）：坏账核销 3–4 岗并联审批，通过后按原出借归属自动写入项目 `OperatingFact` + `OperatingImpactEntry`（严守三层口径）或公司日常损失；
  4. 新增 `LoanBilateralOffsetService`（`/loan-bilateral-offsets/*`）：同人双向互抵 5 态双轨（财务主管密码确认生效 / 出纳提交复核），同步投影至借出池与 `#783` 借入池，支持冲销及超额回滚保护；
  5. 新增聚合读接口 `/loan-ledgers/summary` 与各 Tab 列表（汇总对外出借、员工暂支、外部垫资借入、公司互转借款及双向往来识别）。
- **验收门禁**：PG16 实库集成测试覆盖全额抵扣 0 元实付、甲借乙抵自动生成公司间往来与冲销回滚、挂项目/未挂项目/公共现金三类坏账核销对项目经营总览与公司分账的精确投影、双向互抵并发锁防超额（同时检验不挤占借入侧在途正式归还申请）。
- **依赖**：`Blocked by 第 1 批`

### 第 3 批（对外出借与统一借款总台账前端全屏工作台 · Web Admin · `T2`）
- **目标**：落地全部前端页面与交互闭环，确保桌面端与手机端体验清爽一致。
- **核心交付**：
  1. 导航菜单新增资金域一级入口 **「借款总台账」**（`/借款总台账`）及严密角色门禁；
  2. 新增 `LoanLedgerPage.vue`（统一借款总台账）：顶部应收/应付大卡片、逾期红标、双向往来提醒条、4 个清晰 Tab（别人欠我们 / 员工欠我们 / 我们欠别人 / 公司内部互转隔离）；
  3. 新增全屏工作页与详情页：
     - 对外出借新建/审批/放款/详情页（`/借款总台账/对外出借/新建`、`:id`）；
     - 补录已出借新建/修改/详情页（`/借款总台账/补录已出借/新建`、`:id/修改`、`:id`）；
     - 收回本金新建/修改/详情页（`/借款总台账/收回本金/新建`、`:id/修改`、`:id`，含借款人联想与实时 FIFO 抵扣/超收预览、第三方代还展开项）；
     - 坏账核销申请与详情（挂接在对外出借详情页 + 审批中心支持在线签批）；
     - 双向显式互抵新建/详情页（`/借款总台账/双向互抵/新建`、`:id`，实时预览双方可抵上限）；
  4. 升级合同付款详情「登记实际付款」表单：新增选填「抵扣对外出借借款」折叠区（自动高亮同名借款人、支持跨名勾选与依据上传、动态展示实际净打款与跨口袋往来提示）；
  5. 同步资金明细账新类型筛选/标签、首页待办聚合跳转、全站 web-api / page-action manifests、`typecheck`、`lint`、`check:ui` 与 Vitest 测试。
- **依赖**：`Blocked by 第 2 批`

### 第 4 批（活文档同步、端到端验收与生产发布准备 · Docs & E2E · `T2`）
- **目标**：全链路真实演练验收与活文档收口。
- **核心交付**：
  1. 补齐核心业务 E2E 用例（新出借审批放款 → 合同实付跨口袋抵扣 → 剩余收回 → 坏账核销 → 双向互抵 → 总台账与 `.xlsx` 明细账核对）；
  2. 同步更新 3 份现行活文档：[`docs/specs/operating-ledger-and-funds.md`](operating-ledger-and-funds.md)、[`docs/specs/approvals-and-notifications.md`](approvals-and-notifications.md)、[`docs/specs/organization-roles-and-access.md`](organization-roles-and-access.md)；
  3. 输出完整发版核查清单，经所有者确认后按单人极简运维手册执行生产发版与备份验收。
- **依赖**：`Blocked by 第 3 批`
