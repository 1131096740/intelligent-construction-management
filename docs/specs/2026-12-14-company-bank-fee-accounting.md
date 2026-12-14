# 公司对公户「银行手续费与银行扣费」记账正式规格与开发计划

| 项目 | 内容 |
| --- | --- |
| 日期 | 2026-12-14 |
| 决策来源 | 业务所有者既定大方向 + `/grill-me` 4 轮逐项拍板确认 + 代码现状核查（守恒触发器、5 条出款链路、退款与冲销链路） |
| 适用范围 | 启用中的我方公司对公户（不含公共现金）、5 条对公户出款链路（合同实付、统一资金办理工作台含批量付款、资金转款、本金归还、线下已付补录）、独立「登记银行扣费」入口、资金明细账与标准 Excel（`.xlsx`）导出 |
| 变更分档 | **T1**（资金与不可逆：涉及数据库迁移、公司对公户余额与来源批次守恒、随单与独立扣费统一权威表、5 条出款与线下补录冲销联动、私有文件绑定守卫、权限与审计日志） |
| 迁移占位 | 紧随当前 `main` 基线 `#394`（`20261214010000_s2_a_db_hardening_and_refresh_family`），按实际合入顺序占用下一可用迁移编号 |
| 同步活文档 | 交付合并后同步更新 [`docs/specs/operating-ledger-and-funds.md`](operating-ledger-and-funds.md) 第 3.1 节与第 4.2 节 |

---

## 一、既定大方向与 4 项所有者拍板结论

### 1.1 既定业务大方向

1. **双入口记账**：
   - **入口 1（随单银行手续费）**：出纳/财务办理**公司对公户**出款时——覆盖 ① 合同实付、② 统一资金办理工作台（含员工报销批量付款、零星材料付款、零星费用付款、员工暂支放款）、③ 资金转款（公司对公户转公共现金、公司间内部转账转出）、④ 本金归还实付、⑤ 线下已付补录——增加选填 **「银行手续费（元，默认 0）」**；只扣我方转出对公户余额，**绝不计入收款方/合同/结算/借款人/转入账户的已付或到账金额**。（公共现金出款不展示也不接受银行手续费。）
   - **入口 2（独立登记银行扣费）**：在「资金账户 → 各公司资金」新增轻量的 **「登记银行扣费」** 入口，覆盖账户管理月费、网银/U盾年费、短信服务费、电子回单费、转账手续费补录及其他银行直接扣费。
2. **费用归属**：统一归属 **「公司日常 / 财务费用」**，**绝不摊进任何具体项目成本**（项目专项保函费等大额费用仍走项目零星费用或费用报销）。
3. **审批口径**：属于银行直接扣款，**不走董事长/总经理事前审批**。

### 1.2 `/grill-me` 4 块边界最终拍板结论

| 编号 | 决策主题 | 最终结论 |
| --- | --- | --- |
| D1 | 权限与复核门槛 | **核对日后实扣（`post_opening_deduct`）一律免复核一步生效（无金额阈值）**：出纳（`finance_staff`）和财务主管（`finance_director`）办理随单手续费，以及独立登记核对日后银行扣费（不论金额大小）均直接生效；**核对日前已含期初（`included_in_opening`，不动余额）** 沿用统一双轨——财务主管本人密码二次确认一步生效，出纳提交进入 `pending_review` 待财务主管复核（退回后原出纳可修改重提或作废放弃）；会计（`finance_accountant`）与管理层全量只读。 |
| D2 | 资金来源批次扣减规则 | **系统自动按优先级扣减（允许展开微调）**：严格满足 `balanceYuan === SUM(sources)` 数据库守恒铁律，按 **① 公司日常（`company_daily`）→ ② 统筹待归属（`pending`）→ ③ 其余可用余额充足批次（随单手续费优先顺延本笔出款所用批次，独立扣费按可用余额顺延）** 自动生成扣减分摊，出纳无需为几元手续费手工拆分；哪怕扣自项目款批次，也**仅扣减账户资金池、绝不摊进该项目经营成本**。 |
| D3 | 三态防错、错账冲销与原单联动 | ① **三态防错**：独立银行扣费按账户最新已确认核对日 `asOfDate` 三态锁定（早于不动余额 / 同日二选一 / 晚于实时扣余额；未建期初阻断，余额未知或有待复核更正禁用扣余额、放行核对日前补录）；随单手续费自动跟随原出款单余额口径；② **错账冲销**：财务主管本人密码二次确认可单独冲销录错的手续费并回补原来源后代批次余额（若扣费后同账户做过「余额核对更正」，跨 `correction` 红线双端禁止直接冲销回补余额）；③ **原业务联动**：**原业务真实退款（如供应商退货退款）保留银行手续费**（银行不退手续费）；**线下已付补录单整单冲销作废**（录错/重录）时，自动同步一并冲销关联的随单手续费（若已跨余额更正或已被单独冲销则按红线拦截/幂等跳过）。 |
| D4 | 明细账展示、批量付款与 Excel 导出 | ① **随单手续费单独成行**：在资金明细账与导出中与原出款拆为两条紧邻独立流水（与网银扣款 1:1 对齐），统一归入 **「银行手续费」** 业务类型（冲销记为 **「银行手续费冲销」**），标注关联原单号与一键跳转链接，归属标为「公司日常 / 财务费用」；核对日前不动余额的默认折叠不计期间小计；② **批量付款**：支持在批量提交区填写 1 个「本次批量转账银行手续费（元，默认 0）」，记为关联该批量付款批次的 1 条手续费，不拆进个人报销单；③ **凭证与导出**：随单手续费跟随原出款凭据无需重复上传；独立扣费须选费用类别 + 填文字说明（必填），图片/PDF 附件选填；资金明细账统一导出标准 **Excel 表格（`.xlsx`）**，支持按「银行手续费」单独筛选统计年度财务费用。 |

---

## 二、统一权威模型与 5 条出款链路集成协议

### 2.1 统一权威表：`BankFeeRegistration` + `BankFeeSourceAllocation`

无论随单手续费还是独立银行扣费，全部统一沉淀至 `BankFeeRegistration`，保证只有**一套守恒触发器、一套明细账投影、一套冲销机制与一套年度统计口径**：

- **核心字段**：
  - `id`, `code (UNIQUE，如 BF-20261214-0001)`, `status ('pending_review' | 'returned' | 'confirmed' | 'reversed' | 'cancelled')`, `revision`
  - `entryMode ('attached_to_payment' | 'standalone')`
  - `feeCategory ('transfer_fee' | 'account_management_fee' | 'online_banking_fee' | 'sms_fee' | 'receipt_fee' | 'other')`（随单手续费默认 `'transfer_fee'`）
  - `accountId (FK RegisteredFundAccount)`, `scopeKey`, `companyEntityId (NOT NULL, FK CompanyEntity)`, `accountNameSnapshot`（表级 CHECK 严禁 `public_cash`）
  - `openingTreatment ('post_opening_deduct' | 'included_in_opening')`, `anchorAsOfDate (YYYY-MM-DD)`
  - `amountCents BIGINT CHECK (> 0)`（整分落库，转为 `DECIMAL(24,4)` 参与余额守恒计算）
  - `occurredOn (YYYY-MM-DD)`（随单手续费自动取原出款日；独立扣费由经办人填写且禁未来日期）
  - **原出款单关联（仅 `attached_to_payment` 非空，`standalone` 全为 `NULL`）**：
    - `sourceBusinessType`：`contract_payment_execution | operational_payment | expense_claim_payment_batch | employee_loan_disbursement | fund_account_transfer | company_transfer | principal_return_payment | offline_paid_backfill`
    - `sourceBusinessId TEXT`
    - `sourceBusinessCodeSnapshot TEXT`
    - `UNIQUE (sourceBusinessType, sourceBusinessId)`（保证同一笔出款单至多关联 1 条随单银行手续费，彻底防重记）
  - `evidenceReference TEXT NOT NULL`（随单自动生成如“随单转账手续费 · 关联单据 XXX”，独立扣费必填）
  - `evidenceFileId TEXT UNIQUE REFERENCES FileObject(id) ON DELETE RESTRICT`（独立扣费选填私有附件）
  - `note TEXT`
  - `registrationId TEXT UNIQUE REFERENCES FundAccountBalanceRegistration(id) ON DELETE RESTRICT`（`post_opening_deduct` 且 `confirmed/reversed` 非空）
  - `reversalRegistrationId TEXT UNIQUE REFERENCES FundAccountBalanceRegistration(id) ON DELETE RESTRICT`（`post_opening_deduct` 且 `reversed` 非空）
  - 5 态审计字段（`createdByUserId`, `confirmedAt/By`, `reviewNote`, `returnedAt/By`, `returnReason`, `cancelledAt/By`, `cancelReason`, `reversedAt/By`, `reversalReason`）、`idempotencyKey (UNIQUE)`、`reversalIdempotencyKey (UNIQUE)`、`payloadFingerprint`。
- **子表 `BankFeeSourceAllocation`**：
  - `id`, `bankFeeId`, `sourceBatchId (FK FundAccountSourceBatch)`, `amountYuan DECIMAL(24,4) CHECK (> 0)`，`UNIQUE (bankFeeId, sourceBatchId)`。
  - 精确记录该笔扣费从哪些来源批次扣减了多少元，作为后续冲销准确回补对应后代批次的唯一依据。

### 2.2 资金来源批次自动扣减算法（共享纯函数 `planBankFeeSourceAllocations`）

在已锁定 `RegisteredFundAccount` 且计算完最新 `availableRegisteredBalance(tx, currentReg)` 后执行（过滤掉存在 `pendingAllocations` 冲突或可用额 `<= 0` 的批次）：

1. **校验总余额充足**：`available.balanceYuan >= bankFeeYuan`（若为随单手续费，须校验扣完原出款后的剩余 `available.balanceYuan >= bankFeeYuan`），不足立即抛出清晰余额不足提示并回滚整个出款事务；
2. **若前端显式传入人工微调的 `feeSourceAllocations`**：逐笔校验合法性与可用余额，合计严格等于 `bankFeeYuan`；
3. **默认自动分配顺序（出纳零负担）**：
   - 第 1 优先级：`projectStatus === 'company_daily'`（按 `lineNo ASC` 依次扣减）；
   - 第 2 优先级：`projectStatus === 'pending'`（按 `lineNo ASC` 依次扣减）；
   - 第 3 优先级（仅当上述两类余额不足时）：
     - 若为**随单手续费**：优先从**本笔原出款已选中的来源批次**剩余可用额中顺延扣减（按 `lineNo ASC`），仍不足再从其余 `projectStatus === 'project'` 可用批次按 `lineNo ASC` 顺延扣减；
     - 若为**独立银行扣费**：从其余 `projectStatus === 'project'` 可用批次按 `lineNo ASC` 顺延扣减。
4. **守恒写库**：新建 `FundAccountBalanceRegistration(kind = 'bank_fee', status = 'confirmed', balanceYuan = prev.balanceYuan - feeYuan)`，克隆全部来源批次并扣减本算法分配的批次金额，写入 `BankFeeSourceAllocation`。

### 2.3 5 条出款链路集成细节与关键避坑点

所有 5 条链路均在**原出款同一数据库事务内**调用共享服务 `BankFeeService.recordAttachedInTransaction(tx, ...)`（`bankFeeCents = 0n` 或未传时完全零开销跳过）：

| 出款链路 | 集成位置与金额/口径规则 | 关键防错与避坑点 |
| --- | --- | --- |
| **1. 合同实付**（`PaymentExecution`） | `PaymentExecutionService` / `registered-payment-funding.ts`：入参新增可选 `bankFeeCents`（仅公司对公户允许） | **关键避坑**：合同实付本身写 `RegisteredFundPaymentAllocation`（未覆盖分摊），不新建 `FundAccountBalanceRegistration` 行。当 `bankFeeCents > 0` 时，先校验 `availableRegisteredBalance` 同时覆盖 `paymentAmount + bankFeeCents`（且单批次扣除本次合同实付分摊后仍足够扣 `bankFeeCents`），随后新建 `kind = 'bank_fee'` 登记并**原样保留 `coveredExecutionIds = current.coveredExecutionIds`**，确保新登记上未覆盖的合同实付分摊继续正常生效、既不双扣也不漏扣；后续 `PaymentRefundService` 退款不退手续费。 |
| **2. 统一资金办理工作台（含批量付款）** | `registered-operational-payment.ts`（零星材料/零星费用/单笔报销）、`expense-claim-payment-batch.service.ts`（批量付款整批 1 个 `bankFeeCents`）、`employee-loan-funding.ts`（员工暂支放款） | 仅公司对公户开放；在原出款写入 `operational_payment` / `employee_loan_disbursement` 登记并更新余额后，同事务紧接以最新登记为前驱写入 `kind = 'bank_fee'` 登记（两步同锁，余额与批次严格链式守恒）；员工报销批量付款的手续费挂 `expense_claim_payment_batch`，绝不拆摊到任何员工报销单或借款余额。 |
| **3. 资金转款** | `FundAccountTransferService`（公司对公户 → 公共现金）与 `CompanyTransferService`（我方公司间内部转账） | 仅转出账户为公司对公户时开放；手续费在转出公司对公户**发起/确认扣款同事务**额外扣减，转入公共现金或转入公司的到账金额、公司间往来借款本金均不含手续费；若转款被拒收退回，原转账本金按原链路处理，手续费默认不自动退回（如系误录由财务主管单独冲销）。 |
| **4. 本金归还实付** | `FundPrincipalReturnService.pay()` | 仅公司对公户开放；`application.paidYuan` 与 `principal_return` 登记仅记归还本金，紧接同事务写 `kind = 'bank_fee'` 扣减手续费，不占用待归还本金额度。 |
| **5. 线下已付补录** | `OfflinePaidBackfillService`（`create` / `resubmit` / `confirm` / `reverse`） | 仅公司对公户开放；随单手续费自动继承补录单 `openingTreatment`（`included_in_opening` 时手续费亦不动余额，`post_opening_deduct` 时随补录单确认生效扣余额）；**冲销联动（D3）**：当线下已付补录单执行整单冲销作废时，同事务自动检查关联 `BankFeeRegistration`——若仍为 `confirmed`，一并执行冲销并回补手续费来源批次（若手续费已被跨 `correction` 锁死则联动拦截提示，若手续费已被财务主管提前单独冲销则幂等跳过）。 |

---

## 三、数据库迁移与 P0 技术红线

1. **迁移编号与授权**：紧随当前 `main` 基线 `#394` 占下一可用编号；对 `BankFeeRegistration`、`BankFeeSourceAllocation` 仅授予 `jiangkong_runtime` `SELECT, INSERT, UPDATE`（严禁 `DELETE`），授予 `jiangkong_backup_reader` `SELECT`。
2. **扩展 `FundAccountBalanceRegistration_transfer_kind_check`**：新增 `'bank_fee'`、`'bank_fee_reversal'` 两类合法 `kind`。
3. **表级约束与触发器**：
   - `BankFeeRegistration` 严格 CHECK：强制 `companyEntityId IS NOT NULL AND scopeKey = 'company:' || companyEntityId`（数据库层封死公共现金）；`attached_to_payment` 与 `standalone` 字段互斥；5 态元组完整约束；三态日期守卫（`post_opening_deduct => occurredOn >= anchorAsOfDate`、`included_in_opening => occurredOn <= anchorAsOfDate`）；
   - 5 态不可变触发器（`BankFeeRegistration_immutable`，禁删及终态篡改）；
   - 扣减守恒触发器（`FundAccountBalanceRegistration_bank_fee`）：校验 `kind = 'bank_fee'` 登记与 `BankFeeRegistration` / `BankFeeSourceAllocation` 金额精确守恒；
   - 冲销守恒与跨 `correction` 拦截触发器（`FundAccountBalanceRegistration_bank_fee_reversal`）：校验 `kind = 'bank_fee_reversal'` 精确回补原来源后代批次，且不存在版本号大于原扣费登记的已确认 `correction` 登记。
4. **私有文件守卫与 S2-A 权限红线**：
   - **严禁修改已 SHA-256 密封的 `jg_file_business_binding_columns()` 或在 `FileObject` 上新增触发器**；
   - 将独立资金凭证守卫（`jg_efb_*`）扩展互查 `BankFeeRegistration.evidenceFileId`，并同步登记至 `NON_RECEIPT_FILE_BINDINGS`、`fund-receipt-opening-policy.ts`、`file.service.ts` 下载权限校验与 `DraftRetentionService`；
   - 新独立 Controller 路径挂载顶层 `/bank-fees/*`（严禁挂 `/fund-accounts/<单段>` 撞 `read-cache.ts` 缓存），全量路由显式标注 `@RequireGlobalPositions(...)` 并登记 `operational-write-freeze.registry.ts`（`"finance"` 模块）；
   - 同步 5 处动态门禁链式哈希与 `business-zeroing-policy`。
5. **经营总账隔离红线**：`BankFeeRegistration` **绝不写入 `OperatingImpactEntry`、绝不进入项目经营总览成本或单公司项目分账**，仅反映在公司对公户余额、资金明细账、银行手续费台账与 Excel 财务费用统计中。

---

## 四、可落地开发计划（3 批渐进交付）

建议按依赖拆为 1 个 Epic + 3 个独立可提测批次（每批过对应全量门禁，合入 `main` 后盯绿完整 CI）：

### 第 1 批（T1 · 迁移、银行扣费核心服务与独立入口后端）
- **核心交付**：
  1. 新增 Prisma Schema 与迁移脚本（`BankFeeRegistration`、`BankFeeSourceAllocation`、`FundAccountBalanceRegistration_transfer_kind_check` 扩展、守恒与跨 `correction` 触发器、扩展 `jg_efb_*` 文件互查与授权）；
  2. 同步 `NON_RECEIPT_FILE_BINDINGS`、`file.service.ts`、`operational-write-freeze.registry.ts`、`business-zeroing-policy` 及动态门禁测试；
  3. 实现共享纯模块 `planBankFeeSourceAllocations`（优先级自动扣减 + 手工微调校验）与 `BankFeeService` / `BankFeeController`（`/bank-fees/*`：独立登记银行扣费、双轨权限、5 态流转、财务主管密码确认冲销、跨 `correction` 拦截、按公司/时间/费用类别汇总查询）；
  4. 补齐 Jest 单元 + 真实 PostgreSQL 16（`jiangkong_runtime`）集成测试（验证自动扣减优先级、守恒触发器、公共现金 DB 级拦截、跨 `correction` 冲销拦截、私有文件跨表复用拦截、会计全量只读）。

### 第 2 批（T1 · 5 条出款链路随单手续费集成、明细账投影与 Excel 导出）
- **依赖**：`Blocked by 第 1 批`
- **核心交付**：
  1. 在 5 条对公户出款后端链路接入可选 `bankFeeCents`（及可选微调 `feeSourceAllocations`）并同事务调用 `BankFeeService.recordAttachedInTransaction`：
     - 合同实付（含 `coveredExecutionIds` 保真与 `availableRegisteredBalance` 联合校验）；
     - 统一资金办理工作台（含单笔与批量付款整批手续费、员工暂支放款）；
     - 资金转款（公司对公户转现金 + 公司间内部转账转出）；
     - 本金归还实付；
     - 线下已付补录（含继承 `openingTreatment` 及整单冲销作废自动联动冲销随单手续费）；
  2. 升级 `fund-account-history-details.ts`、首页/资金页待办聚合（`fund-account-work-items.ts`）与后端标准 Excel（`.xlsx`）导出：
     - `bank_fee` / `bank_fee_reversal` 独立成行映射并关联原单跳转；
     - `included_in_opening` 历史银行扣费默认折叠不计期间小计；
     - Excel 导出支持「银行手续费」单独筛选与年度财务费用汇总；
  3. 补齐 5 条链路（含合同实付退款不退手续费、线下补录冲销联动冲销手续费、批量付款整批手续费）的 Jest + PG16 实库测试。

### 第 3 批（T2 · 前端双入口、资金明细账筛选与活文档同步）
- **依赖**：`Blocked by 第 2 批`
- **核心交付**：
  1. 「资金账户 → 各公司资金」卡片新增 **「登记银行扣费」** 快捷按钮及全屏工作页（`/资金账户/银行扣费/新建`、`:id/修改`、`:id` 详情，采用 `JgActionPageShell`，复用 `useFundAccountOpeningTreatment` 三态防错，展示自动扣减来源批次预览并支持折叠展开微调，历史补录一步生效强制密码二次确认且不写 `localStorage`）；
  2. 在 5 处出款前端界面（合同实付登记、统一资金办理工作台含批量付款、资金转款、本金归还登记、线下已付补录新建/修改页），当所选付款账户为**公司对公户**时新增选填 **「银行手续费（元，默认 0）」** 输入框（带大写人民币提示与“仅扣对公户余额、不计入收款方/合同已付”明确说明，公共现金自动隐藏）；
  3. 升级资金账户顶部待复核/退回横幅（聚合核对日前历史银行扣费待复核单）、资金明细账筛选增加「银行手续费 / 银行手续费冲销」独立选项与原单跳转、导出按钮输出标准 Excel（`.xlsx`）；
  4. 同步路由守卫与全站 web-api / page-action manifests，跑齐 Vitest、`typecheck`、`lint`、`check:ui` 与 `pnpm verify:verification-tier:local`；
  5. 同步更新 [`docs/specs/operating-ledger-and-funds.md`](operating-ledger-and-funds.md)。
