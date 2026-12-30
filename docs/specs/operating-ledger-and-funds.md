# 项目经营总账、历史接管、资金往来与付款执行活文档（Living Spec）

> **本文档状态**：现行权威活文档（Living Spec）。整合自 [`2026-08-12` 正式规格](2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md)（其中第 28–29 节受门禁硬解析保持原位不变）、`2026-11-05` 简化规格（`PAY-01`–`PAY-17`、`HIS-01`–`HIS-12`、`FND-01`–`FND-23`、`OPS-01`–`OPS-16`）、`#279` 必要支出预留、`#275` 清分对账、`#280` 资金争议、`#108` 只读导出与工作预算、`2026-10-19` 公司互转、`2026-12-08` 公共现金支付与现金回流、`2026-12-10` 历史收款三态防错与营业外收入（Epic `#687`）、[`2026-12-14` 对上合同收款与收款公司资金账户实时联动](2026-12-14-upward-remittance-fund-account-linkage.md)（Epic `#779`）、`2026-12-14` 公司间互转 V2 联动资金账户与全站实付权限硬边界收口、[`2026-12-14` 垫资/借款全额录借入与出资方滚动归还补录](2026-12-14-principal-repayment-backfill-and-contributor-rolling-ledger.md)（Epic `#783`）、[`2026-12-15` 对外出借资金与统一借款总台账](2026-12-15-outbound-loans-and-unified-loan-ledger.md)（Epic `#813` / `#814`–`#817`，迁移 `#399` & `#401`）、`2026-12-16` 我方公司自营总包项目模式（`#842`/`#843` 及 PR 3，迁移 `#406`）、`2026-12-18` 财务与资金深度优化 Phase 1–3（Phase 1 `#846` 迁移 `#407` P0 账表修平基线；Phase 2 `#847` 迁移 `#408` & `#409` 内部银行净头寸、公共现金统一池自动扣减与同账户跨项目放行、老项目旧欠抵扣与公司统筹资金三通道；Phase 3 迁移 `#410` 老板 4 张决策总表、正式本金归还实付冲销与常规报销实付冲销闭环），以及 `#559`/`#560`/`#578`/`#616`–`#618`/`#634`–`#635`/`#665`–`#669`/`#682`/`#704`/`#707` 等主线演进。旧日期规格已归档至 [`../archive/specs/`](../archive/specs/)。

---

## 一、项目经营总账核心公理（`2026-08-12` & `OPS-01`–`OPS-16`）

### 1.1 一条事实多方投影与三层经营口径

- **唯一权威事实、绝不重复记账**：任何真实经营动作只记录一条权威业务事实，由后台投影至「项目合并总览」「我方公司主体分账」「资金账户流水」「应收应付/往来」，严禁在多个台账中重复录入或重复累加成本、收入或资金流（`OPS-11`–`OPS-12`、`2026-08-12` `POL-INV`）。
- **三层并行视角**（详见 [`contracts-and-settlements.md`](contracts-and-settlements.md) 与 `2026-10-19`）：
  1. **项目合并整体经营**：`业主确认结算收入 + 项目营业外收入 - 项目已确认成本`（下游表内/表外已确认结算、批量采购、报销、历史无合同费用、施工企业确认扣费、`OPS-16` 履约确认成本；排除我方与施工企业之间对上内部重复收入与资金拨付）。
  2. **施工企业层面**：施工企业收到业主拨款、对外付下游与付我方（点击可下钻至逐笔收款方/金额/时间；我方收到后转付下游不重复计为施工企业直接已付）、施工企业账上留存资金（业主付 100 - 施工付我方 80 = 施工留存 20，**不得误算为施工企业管理费或我方利润**，`OPS-10`）。
  3. **我方具体公司主体分账**：仅投影各参与公司真实归属合同、成本、收付、垫资与往来；`public_cash` 支出的项目成本进项目合并成本，**不强挂任何单一公司**（`FND-22`、`2026-12-08`）。
- **我方公司自营总包模式（`contractingMode = 'self_operated'`，`#842`/`#843`，迁移 `#406`）**：
  - 项目支持三态承包模式：`unconfigured`（未配置）、`external_construction_enterprise`（外部施工企业挂靠，沿用三层视角）与 `self_operated`（我方公司自营总包，通过 `POST /projects/:projectId/self-operated-general-contractor` 一次绑定我方总包公司、同步建立受保护参与公司与 `self_operated_anchor` 并一步启用项目经营账，绑定后永久锁定、禁止跨模式改绑）；
  - 自营总包项目无外部施工企业挂靠层，经营视角精简为「项目合并整体经营 + 我方具体公司主体分账」两层，数据库与后端防火墙严禁写入任何 `construction_enterprise_funds_*` 分录或暴露 `self_operated_anchor` 给外部施工企业视图；多我方公司持资归集通过 `OperatingProjectionReadModel.companyProjectFundsByCompanyCents` 统一读取。
- **业主结算与收款（`OPS-01`–`OPS-03`, `OPS-15`, `#843`）**：由具备 `OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES` 权限的四部门 8 岗（`contract_director`、`contract_staff`、`budget_director`、`budget_staff`、`comprehensive_director`、`comprehensive_staff`、`finance_director`、`finance_staff`；只读查阅涵盖项目经营可读业务岗与上述 8 登记岗共 15 个业务岗，严禁包含 `super_admin` 及会计写操作）在项目总览或「业主结算与收款」页直接登记业主结算与业主收款；**业主可在未形成结算前支付预付款**（后结算时自动抵扣并展示未结算预付款/已结算未收，`OPS-02`）；业主结算支持负数冲减且累计不得低于 `0`（不改写既有实收事实，`OPS-03`）。
  - **自营总包业主直接收款与对公户资金三态联动（`owner_payment_to_company`，`#843`）**：自营总包项目业主工程款直接付至我方总包公司对公户，按收款公司最新已确认核对日 `latestConfirmed.asOfDate` 执行三态日期防错：
    - 核对日后实收（`post_opening_add`，出纳或财务主管填核对依据与本人登录密码一步确认生效）同事务增加收款公司资金账户余额、新建「业主工程款 · `<业主名称>`」项目 `FundAccountSourceBatch`、计入该项目自有资金池（`ProjectFundingAvailabilityService`）并写入经营总账（`company_project_funds_increase` + `receivable_decrease`），绝不产生施工企业资金分录；余额未知或存在待复核余额更正时严格拦截实收；
    - 核对日前已含期初（`included_in_opening`，仅 `finance_director` 可录）仅记经营与应收台账、严禁改写账户余额，在资金明细账中默认折叠且不计入期间收支小计；
    - 完整支持 `OPS-09` 同公司更正（链式净调增/净调减防重复扣减）、财务主管密码确认红冲及跨已确认余额更正（`correction`）硬拦截（`409 CROSS_CORRECTION_CONFIRMATION_REQUIRED`，仅允许财务主管显式确认仅更正业务台账、不动已校准余额）。
- **施工企业付款与扣费（`OPS-04`–`OPS-09`）**：
  - 施工企业向我方或下游付款仍须对应已有真实结算（不设施工企业无结算预付款通道，`OPS-05`），允许如实记录超付并发出提醒；
  - 施工企业付我方（`affiliate_remittance_to_company`，`OPS-06` & Epic `#779`）须先核实实际到账后由出纳（`finance_staff`，仅限核对后实收 `post_opening_add`）或财务主管（`finance_director`，支持 `post_opening_add` 与已含期初 `included_in_opening`）凭必填核对文字依据（回单附件与关联银行流水自愿防重选填）与本人登录密码二次确认**一步确认生效**（永久移除「待确认」与纯口头通知加余额；**会计只读查账，综合部仅保留付下游**）。同一权威事实同事务按收款公司最新已确认核对日 `asOfDate` 执行三态日期防错：核对后实收同步增加收款公司资金账户余额并新建归属当前项目的 `FundAccountSourceBatch`，**未建期初或余额未知（`balanceYuan IS NULL`）或存在待复核余额更正时严格拦截实收**；核对日前已含期初仅记经营与对上台账、严禁改写余额；
  - 施工企业实际扣费（`OPS-08`）按费用名称 + 实际金额直接扣减施工账上项目资金并计对应成本；误录经统一更正（`OPS-09`）由财务主管确认后保留原记录并按「原单口径 / 是否同公司 / 是否越过核对日」自动按净差额调增减原项目来源批次与收款公司余额，或先全额冲回原账户再按新口径校验入账；若原单入账后已发生「余额核对更正（`correction`）」，系统触发跨余额更正预警与数据库硬拦截，仅允许财务主管显式确认仅更正业务台账、不改动已校准余额。
- **项目经营盈亏与资料缺口诚实表达（`OPS-13`–`OPS-14`）**：当前经营盈亏 `currentOperatingProfit = confirmedIncome + nonOperatingIncome - confirmedCost`（扣除预计清分即 `currentEstimatedProfit`）；资料不完整时明确标示「数据待补充」并展示已知数，**不将缺失当 `0`，不做预计利润或利润分配功能**。未付列示严格区分「已结算未付」「审批中占额」「已批准待付」，不重复相加且不跨合同自动抵扣。

---

## 二、付款审批、预付款、暂付、出纳执行与退款（`PAY-01`–`PAY-17`, `#559`, `#560`）

### 2.1 付款申请与额度并发控（`PAY-01`–`PAY-10`）

1. **合同付款基数与在途占额（`PAY-01`–`PAY-05`，`2026-12-24` 发起岗扩面收口）**：
   - 合同付款申请（`payment.create`，覆盖结算付款、已签结算付款、合同预付款、直接付款合同及表外合同付款需求，与 `temporary_contract_advance.create` 保持一致）统一由 `ACTION_REQUIRED_ROLES["payment.create"]` 单一真相授权 **8 个业务发起岗位**：`contract_staff`（合同员）、`contract_director`（合同部主管）、`project_manager`（项目经理）、`comprehensive_director`（综合部主管）、`comprehensive_staff`（综合部职员）、`material_staff`（物资员）、`material_director`（物资部主管）、`engineering_director`（项目技术总工），统一同步至业务录入字段级权限定义；其中纯项目级岗位（`project_manager`、`material_staff`、`engineering_director`）严格受本人当前有效任职项目范围隔离，公司级岗位（`contract_director`、`material_director`、`comprehensive_director`）按公司级启用项目范围办理，双范围岗位（`contract_staff`、`comprehensive_staff`，属 `DUAL_SCOPE_ROLE_KEYS`）按其实际公司级或项目级任职范围办理，新增物资/工程发起岗不按合同类型额外设限。
   - **严守资金计划与敏感台账边界**：`payment_plan.*`（项目资金计划）与敏感付款台账（`SENSITIVE_LEDGER_READ_ROLE_KEYS` / `ledger_payment` = `/付款管理`）权限边界保持不变；无 `ledger_payment` 权限的发起岗（`contract_staff`、`material_staff`、`material_director`、`engineering_director`）仅可通过 `/付款工作台` 发起申请、管理本人草稿并查阅本人已提交的 `/付款管理/:paymentId` 详情，工作台与详情页按 `ledger_payment` 能力隐藏/替换返回付款台账入口，不开放全局付款台账。普通员工、财务三岗及 `super_admin` 均不具备 `payment.create` 发起权。
   - 发起付款申请时显式展示合同原文付款约定（供审批人自主判断，不按比例机械拦截，`PAY-02`）；
   - `可付净余额 = 支付口径累计有效结算 - 净有效实付 - 所有尚未支付占用（审批中 + 已批准待付 + 部分实付剩余）`（在后端事务锁内校验，`PAY-03`）；
   - 当结算负数调减导致在途合计剩余待付超出新可付余额时，**暂停相关未付申请**；已实付不动，待后续撤回/核减或新结算补足余额后自动解除暂停（`PAY-04`–`PAY-05`）。
2. **已签合同预付款与 30% 预警（`PAY-07`–`PAY-08` & `#559`）**：
   - 我方表内合同即使尚无已确认结算，也支持发起合同预付款审批（`advanceLimitYuan` 边界与累计已付超已签金额 **30% 红色预警**，`#559`/`#627`）；预付款计入累计已付，后续形成结算后自动汇总核抵并清晰区分「尚未结算预付款」与应付欠款，绝不跨合同自动抵扣（`PAY-08`）。
3. **未签合同急付 / 待补合同暂付款（`#560`）**：
   - 对未签合同的紧急付款提供受控 `TemporaryContractAdvance` 通道，执行严格四岗审批与同项目超期滞留拦截，后续须核销转挂正式生效合同或转为无合同项目费用（L3 级高危二次确认）。
4. **其他合同（需结算）、直接付款合同（免结算直付）与无合同特殊项目支出（`PAY-09`, `PAY-17`）**：
   - **「其他合同（需结算）」与「直接付款合同（免结算直付）」互斥分流（`PAY-09`，详见 [`contracts-and-settlements.md`](contracts-and-settlements.md) `CON-01`）**：
     - **其他合同（需结算，`other`）**：按累计已确认结算申请付款，允许按现行表内/表外规则申请合同预付款，已确认结算自动计入项目成本（严禁再办履约完工确认重复入成本）；按 `2026-12-30` 业务所有者拍板（方向 1），常规固定总价小协议优先推荐选择「其他合同 + 合同部主管 1 岗简易已签结算」。
     - **直接付款合同（免结算直付，`general_direct_payment`）**：按生效合同约定直接分次申请付款（无固定总价时提醒由人员判断），严禁办理结算与合同预付款；**实付绝不自动计入项目成本，须另办 3 岗履约完工确认（`ContractWorkCompletion`，`OPS-16`）后计入项目成本**。
   - **无合同特殊项目支出（`PAY-17`）**：走普通项目付款串联审批（`项目经理 → 综合部主管 → 财务主管 → 总经理/董事长二选一`），审批确认后计成本，分次实付不重复计成本。

### 2.2 全站 7 类正式实付岗位硬边界、财务主管代办与退款更正（`PAY-11`–`PAY-16`, `#617`, `2026-12-08`, `2026-12-14`, `2026-12-15`）

- **全站 7 类正式实付统一收口（`2026-12-14` & `2026-12-15` Epic `#813`）**：覆盖 ① 合同付款（结算/预付/直付/特殊支出，含实付同步抵扣对外出借借款）、② 待补合同暂付款、③ 垫资本金归还、④ 公司间互转（V2）、⑤ 报销 / 零星费用 / 综合采购 / 合并批量付款 / 员工暂支放款、⑥ 零星材料采购付款、**⑦ 对外出借放款（事前审批通过后实付放款，支持分次与跨口袋放款，对公户放款及核对日后实扣补录均支持选填随单银行手续费 `outbound_loan_disbursement` / `outbound_loan_backfill`）**，统一执行单一后端权威校验（`assertPaymentExecutionAuthority`）与前端账户级门禁：
  - **公共现金账户（`public_cash`）**：严格仅限**现任公共现金保管人（全局 `comprehensive_director`）**办理与接收待办/短信，财务（`finance_staff`、`finance_director`、`finance_accountant`）一律禁止操作（`403`）；
  - **公司对公账户（`company`）**：站内待办铃铛与短信提醒**仅通知出纳（`finance_staff`）**，不打扰财务主管；实际办理权限为 `finance_staff` 直接办理、**`finance_director`（财务主管）全站 7 类统一保留兜底代办能力（须填写 2–500 字代办原因 `directorProxyReason` + 输入本人登录密码二次确认，审计日志明确记录 `executedAsDirectorProxy = true` 与代办原因）**；未兼财务岗的 `comprehensive_director` 一律禁止操作对公户（`403`）；`finance_accountant`（会计）保持全量只读（`#617`）；
  - **边缘入口维持现状**：线下已付补录、对外出借历史/线下补录与收回本金（双轨把关）、实付退款 / 暂支余款退回、独立银行扣费、现金 ↔ 公司资金转款维持各自专属规则不变。
- **跨口袋分次实付（`PAY-11`–`PAY-12`）**：同一笔申请支持多家我方公司或公共现金分次实付，部分付款后其余有权人员待办继续保留直到付清。
- **允许凭证后补与先登记实付日期（`PAY-13`）**：先记录真实付款金额与过去/当日日期（禁未来日期），电子回单凭证可后续补充并标注待补充。
- **实付与退款更正闭环（`PAY-14`–`PAY-16`）**：
  - 录错由统一更正入口提交，经财务主管复核后重算余额（保留原事实，自审须原因+密码）；
  - 实际收到退款按原收款口袋（公司对公户或公共现金）直接登记，显示 `原付 / 退款 / 净付`；拟更正实付金额不得低于该笔已累计退款，分次累计退款不得超有效净实付（`PAY-15`）；
  - **退款对成本影响区分（`PAY-16`）**：多付款退回不重复扣减原已确认成本；无结算退货/取消采购退款同步冲减确认采购成本；有合同结算退款仅增加资金并提示合同部待登记负数冲减结算（待主管复核负结算后再降成本）。

### 2.3 付款域方案 B「三页接力」、1A 迁出与部分付款分账边界（`2026-12-30` 老板拍板 P1/P2/P3）

- **侧栏定位与三页零重叠分工**：在「资金与财务」导航中，**「付款工作台」（`/付款工作台`）排在「合同付款台账」（`/付款管理`）之前**，台账名称保留「合同付款台账」；三页按「申请过程 → 集中打款 → 正式实付总账」清晰接力、每页仅保留 1 张主表：
  1. **「付款工作台」（`/付款工作台`，新建/编辑表单独立至 `/付款工作台/新建`，历史携带 `?draftId=` / `?editPaymentId=` / `?resubmitPaymentId=` / `?contract=` / `?project=` 的深链自动无缝重定向至 `/付款工作台/新建`）**：承载合同付款申请的发起、云端表单草稿（`UserFormDraft`）、退回待修改（含关联资金计划退回子单）、审批流转、已批待付/部分付款、结算调减暂停中、3 类在办待确认单（表外施工企业实付待确认 `ProjectAffiliatePaymentFact`、跨主体代付待确认 `ContractProxyExecution`、实付更正待复核 `PaymentExecutionCorrection`）以及已结束/已作废记录，统一采用 4 页签（`办理中 / 我的草稿 / 退回待修改 / 已结束/已作废`）与顶部 4 阶段轻进度条（`审批中 / 已批待付 / 部分付款 / 待确认补录/更正`，不再与「退回待修改」页签重复）。入口开放至 8 个发起岗 ∪ 10 个敏感台账岗（14 岗）；无 `ledger_payment` 的 4 个发起岗（合同员、物资员、物资主管、项目技术总工）严格隔离仅见本人发起/参与申请与草稿，且绝不暴露合同付款台账入口或计数。
  2. **「资金办理工作台」（`/统一资金办理工作台`）**：出纳（对公户）、综合部主管（公共现金）、财务主管（兜底代办与复核）及董事长（只读）的集中打款柜台，覆盖全站 7 类已审批通过待付单据的优先级排序、互转合并批次、登记实付、补传凭证与 `#1009` 短结/整单作废；原重复挂载在 `/付款管理` 中段的旧「出纳执行面板」已撤除收口（付款详情页 `/付款管理/:paymentId?openPayment=1` 同步保留完整实付登记与凭证能力，零断路）。页面顶部与「资金流水明细账（`/资金流水`）」互明边界（支出待办申请单 vs 全站已入账现金流分录）。
  3. **「合同付款台账」（`/付款管理`）**：彻底拆除原三表叠放，升级为单一标准台账（`FullPaymentLedgerPanel`），**仅统计已实际付出的净额事实**（我方实付、历史接管期初与明细、表外施工企业实付、跨主体代付与待补合同暂付款转挂，已扣除退款与已确认金额/日期更正，绝不含草稿、审批中与未付申请，绝不将对上收款混入付款），权限严格维持 `SENSITIVE_LEDGER_READ_ROLE_KEYS`（10 敏感岗）；顶部常驻双页互链对账条（实时展示当前范围内在办笔数并一键跳付款工作台）、分口径实付小计卡（表内/表外/无合同，自营总包项目隐藏表外卡）与 `unclassified` 显式警示条（确保分口径卡片 + 待确认 === 表格总行数）。
- **部分付款与 `#1009` 短结作废分账及 1A 迁出规则（老板拍板 P1）**：
  - 以批复 100 万、已实付 40 万、尚欠 60 万为例：**「合同付款台账」立即入账已真金白银付出的 40 万**（与资金流水、项目经营严丝合缝）；同时该申请单继续留在**「付款工作台 → 办理中」**并清晰标示 `部分付款（已付 40 万 · 待付 60 万）`，由出纳在「资金办理工作台」继续办理剩余 60 万。
  - **迁出（毕业）条件**：当剩余金额**全额付清**（`paid` 且无未决待续付）时，申请单彻底迁出「付款工作台」，仅留正式实付事实于「合同付款台账」；若经 `#1009` **作废剩余未付余额短结结案**，申请单退出「办理中」迁入工作台「已结束/已作废」（标明已实付 X · 余款 Y 作废），已实付部分保留于「合同付款台账」；若 **0 实付整单作废**，申请单归工作台「已结束/已作废」且绝不进入「合同付款台账」。

---

## 三、公司资金、公共现金、垫资与公司间往来（`FND-01`–`FND-23`, `#578`, `#611`, `#616`, `#634`）

### 3.1 简化银行资金定位与公共现金账户（`FND-01`–`FND-08`）

- **公司登记资金（`FND-02`）**：每家我方公司仅维护一个系统登记银行资金余额（与实际线下银行余额核对），**不建设复杂真实银行档案管理或银企直连转账**。
- **公共现金（`public_cash`，`FND-03`, `2026-12-08`, `#611`, `#616`）**：全系统唯一的公共现金账户**不属于任何一家我方公司**，由当前具名在任 **综合部主管（`comprehensive_director`）** 独占保管与收付；可用于任意项目或公司日常（`#616`）的付款、报销与资金互转；支持**项目费用/两类采购在审批通过后跨口袋实付**（原批公司可改现金付、批现金可改公司付、批待定按实选公司或现金，永久保留原审批快照）。
- **账户余额与项目资金分离（`FND-04`–`FND-08`）**：我方公司资金池支持统筹余额跨项目调剂付款（`#550` 迁移 `#365`），账户总额与各项目归属余额清晰分列，系统登记余额少于实际欲付金额时先核实更正登记余额，不自动凭空造收入。
- **资金流水与明细总账（`FND-23` & `#634` & `#781`/`#782` & `#785`/`#786` & `#788`–`#790` & `#814`–`#817` & `#843`）**：集中展示到账（含 `upward_remittance_receipt` 对上合同工程款到账 / `upward_remittance_correction` 更正 / `upward_remittance_reversal` 冲减、`owner_direct_receipt` 自营总包业主直接工程款到账 / `owner_direct_correction` 更正 / `owner_direct_reversal` 冲减，以及两类均默认折叠且严禁污染期间收支小计的核对日前已含期初历史到账）、实付（含 `principal_repayment_backfill` 已归还本金补录 / `principal_repayment_backfill_reversal` 冲销，明示冲抵原出资方与原出资方指定第三方代收信息，已含期初历史本金补录默认折叠且严禁污染期间收支小计）、**对外出借与收回本金流水（`outbound_loan_disbursement` 对外出借放款 / `outbound_loan_disbursement_reversal` 对外出借冲销回补 / `outbound_loan_repayment` 对外出借收回本金 / `outbound_loan_repayment_reversal` 对外出借收回本金冲销，摘要明示借款人与第三方代还实际付款方并直达 `/借款总台账/...`；核对日前 `included_in_opening` 不动余额补录与收回记录默认折叠展示且严禁计入期间收支小计）**、**公司银行手续费（`bank_fee` / `bank_fee_reversal`：随单手续费与原出款拆为两条紧邻独立流水并附原单跳转，统一归属「公司日常 / 财务费用」绝不摊进项目成本，核对日前历史扣费默认折叠且不计期间小计）**、转入、转出、退款、余额调整与平衡变化，支持按项目/公司/日期/类型（含「银行手续费」「对外出借」「业主直接工程款」及其收放子类筛选）多维筛选直达原单据或项目经营总览，并通过后端 `GET /fund-account-ledger/export.xlsx` 导出标准 Excel（`.xlsx`）对账单（冻结表头、`#,##0.00` 数值金额列、防公式注入转义及严格口径小计，含会计只读导出）。

### 3.2 资金互转、现金交接、垫资与代付往来（`FND-09`–`FND-22`, `#578`）

1. **现金 ↔ 公司资金转移（`FND-09`–`FND-12` & `2026-10-19`）**：
   - **现金转公司**：综合部主管发起锁定“转款待确认”防双花 → 财务确认实际到账入公司资金（驳回不自动恢复可用现金，须确认退现或重提）；
   - **公司转现金**：财务发起 → 综合部主管确认收现；均不计项目收入或成本，并保留原公共现金出资方溯源关系；
   - **我方公司间账户互转 V2（`protocolVersion = 2`，`2026-12-14` 升级，兼容 V1 历史归档）**：
     - 统一覆盖全部类别（`storage` 资金转存、`loan` 临时借款调剂、`repayment` 归还已有往来含同项目公司间代付归还），由财务（`finance_staff` 或 `finance_director`）发起；简化表单直选转出/转入公司，取消强制手填银行卡号，改为选填 `accountRemark`（银行账号/备注）与选填申请依据附件 `evidenceFileId`；
     - 统一走 **2 岗串联审批**：`财务主管（finance_director）→ 董事长/总经理（chairman / general_manager 二选一）`（本人发起自审须填自审原因 + 登录密码二次确认；上线前在途旧并联单保持兼容）；
     - 审批全部通过后，仅向出纳（`finance_staff`）推送实付待办与短信；出纳（或财务主管填 `directorProxyReason` + 密码兜底代办）**一步登记实付并必传银行回单**（校验 `paidOn >= max(source.asOfDate, destination.asOfDate)` 与独立回单文件防复用），在同一数据库事务内按 `accountId ASC` 双锁原子扣减转出公司资金账户及所选来源批次、同步增加转入公司资金账户并生成新来源批次（`storage` 继承原转出批次归属，`loan`/`repayment` 归属目标项目或统筹池），同时投影经营总账/往来余额并在「资金账户明细账」映射 `company_transfer_out`（公司互转转出）、`company_transfer_in`（公司互转转入）、`company_transfer_out_reversal`（公司互转转出冲销）、`company_transfer_in_reversal`（公司互转转入冲销）且直达 `/公司互转台账?recordId=<transferId>`；
     - 银行退票或误录时支持财务主管执行冲销（必填冲销原因 + 登录密码，校验转入批次未被后续付款占用且双方账户未跨已确认余额更正）；上线前既有 `protocolVersion = 1` 历史互转及旧银行流水核验记录保持只读兼容、不改写历史资金余额。
2. **现金保管人交接（`FND-14`）**：原保管人（离职无法登录时由财务代发）填交接实数 → 新保管人核对确认收现，保留完整历史收支，盘盈亏差额标待核对由财务查明更正。
3. **项目垫资、出资方滚动归还补录与员工暂支备用金（`FND-05`, `FND-15`–`FND-18`, `#578`, Epic `#783`）**：
   - **全额录借入 + 逐笔补录已归还（`2026-12-14` Epic `#783`）**：实际收到的垫资/借款统一按原借入全额登记（不设董事长前置额度审批与计息）；所有线下已实际发生的本金归还（不分接管前后）统一通过独立全屏工作页「已归还本金补录（`/principal-repayment-backfills/*`）」逐笔核销并挂凭证；接管后尚未归还的剩余本金继续走现有「发起归还申请 → 串联审批 → 登记实际归还」（本金归还不计项目成本）。
   - **同一出资方跨项目确定性 FIFO 滚动抵扣**：按规范化归集键 `contributorKey`（`company:<id>`、`construction_enterprise:<id>`、`person:<规范化姓名>`、`other:<规范化名称>`）跨项目统一归集「垫资与借款到账（不含公司自有本金）」与「付款自动生成的公司替项目垫资（`RegisteredPaymentProjectAdvance`）」；在途/已批/已实付的正式归还申请额度优先保留，已确认的补录归还池按借入发生日期从早到晚自动抵扣，超还部分自动挂为该出资方「超还 / 待核对差额（`excessRepaidYuan`）」并在后续补录更早历史借入或新增借入时不限日期先后自动抵扣。
   - **付款渠道三态防错、第三方代收与双轨把关**：系统账户（公共现金、启用中公司对公户）按最新确认核对日 `asOfDate` 执行三态防错（`included_in_opening` 不动余额 / 同日二选一 / `post_opening_deduct` 实时扣余额并分摊来源批次），同时支持「非系统登记渠道 / 外部付款（`external_channel`）」（永不动系统余额）；支持勾选「原出资方指定第三方代收」（必填实际收款方与代收依据，资金打给第三方、账务仍冲抵原出资方借入本金）。权限对齐双轨财务把关（公共现金核对日后扣余额仅限在任综合部主管本人密码确认一步生效；其余渠道支持财务主管密码确认一步生效或出纳提交待财务主管复核；会计与高管全量只读），待复核与退回单据统一聚合至首页待办与资金账户顶部横幅。
   - **并发锁序与冲销联动**：相关写事务统一遵守 `RegisteredPrincipalContributorLock(contributorKey) -> RegisteredPrincipalReturnSource / 单据 -> RegisteredFundAccount` 加锁顺序，SQL 触发器在新发起正式归还申请时校验出资方汇总不超额；补录单允许有权限财务主管/保管人密码确认冲销（跨 `correction` 余额更正硬拦截）；原借入单只要无未终止正式归还申请即可直接冲销，原补录金额自动顺延重算。
   - **员工暂支备用金（`#578` 迁移 `#366` 受控恢复）**：在取消历史旧全面发薪/放贷前提下，受控恢复「员工暂支备用金」申请、审批、现金/公司双渠道放款与核销还款闭环，严禁以清理旧模块名义误删该链路。
4. **公司间代付及第三方代还（`FND-19`–`FND-21`）**：甲欠下游 8、乙代付 8 → 下游清偿且形成甲欠乙 8；丙代还乙 8 → 甲乙结清且转为甲欠丙 8，**零重复项目成本、零重复未清债务**。
5. **对外出借资金完整闭环与统一借款总台账（`2026-12-15` Epic `#813` / `#814`–`#817`，迁移 `#399` & `#401`，详见 [`2026-12-15-outbound-loans-and-unified-loan-ledger.md`](2026-12-15-outbound-loans-and-unified-loan-ledger.md)）**：
   - **账务定性与项目/本金口径**：对外出借专管外部个人、包工头/无账号人员、外部单位/合作方、施工企业及在职员工非报销个人借款（现有「员工暂支备用金」继续保持独立、专管后续报销自动冲抵的工作备用金；我方启用中公司之间互借一律走「公司互转台账 V2」，严禁混入对外应收）。对外出借为**纯资金往来**，借出仅扣资金账户余额并记对方欠我本金，**绝不直接计入项目成本，也不自动算作合同已付**；关联项目选填（空为公司层面出借）；**只管本金、不做自动计息**（实收利息单记「营业外收入」），支持选填约定归还日期（`expectedRepayOn`），按北京时间到期未还清时在台账标红提示已逾期天数。
   - **事前审批放款 + 历史/线下补录双轨**：
     - **事前审批轨（`entryMode = 'approval'`，`/outbound-loans/*`）**：挂具体项目走 4 岗串联（`项目经理 → 综合部主管 → 财务主管 → 总经理/董事长二选一`）、不挂项目走 3 岗串联（`综合部主管 → 财务主管 → 总经理/董事长二选一`）；审批全通过后进入 `approved_pending_disbursement`，纳入全站 **7 类正式实付**权限（对公户出纳付/财务主管填原因+密码兜底代办并支持选填随单银行手续费 `outbound_loan_disbursement`，公共现金仅限在任 `comprehensive_director` 办理），支持分次、跨口袋放款，核对日后实扣按动态核对日三态校验并记 `outbound_loan_disbursement` 流水（累计放款严禁超批额）。
     - **历史与线下补录轨（`entryMode = 'backfill'`）**：免管理层事前审批，按原借出全额补录；支持对公户、公共现金（均按 `latestConfirmed.asOfDate` 执行动态核对日三态防错，对公户核对日后实扣支持选填随单银行手续费 `outbound_loan_backfill`）及非系统外部历史渠道（`external_channel`，锁死 `included_in_opening` 永不动余额）；采用 5 态状态机（`pending_review | returned | confirmed | reversed | cancelled`）与双轨财务把关（公共现金核对日后扣余额仅限在任 `comprehensive_director` 密码确认一步生效；其余渠道 `finance_director` / 公共现金不动余额 `comprehensive_director` 密码确认一步生效，`finance_staff` 提交待 `finance_director` 复核/退回）；支持密码确认冲销（存在未终止坏账审批、生效合同实付抵扣切片或跨 `correction` 余额更正时硬拦截）。
   - **收回出借本金与镜像 FIFO 滚动抵扣（`/outbound-loan-repayments/*`）**：复用 `normalizeContributorName` 与统一对象归集键 `counterpartyKey`（与 `#783` 借入侧 `contributorKey` 同源并共用 `RegisteredPrincipalContributorLock` 锁表防 AB-BA 死锁）；按同一借款人跨项目按借出时间从早到晚（FIFO）自动滚动抵扣，单笔收款可冲多笔出借、超收自动挂「超收 / 待核对差额」供后续补录或新出借自动优先抵扣；支持对公户/公共现金动态核对日三态防错（核对日后 `post_opening_add` 加余额建来源批次并记 `outbound_loan_repayment` 流水）与外部渠道，支持勾选「第三方代还」（必填实际付款方与代还依据，资金流明示实际打款方、往来账精准冲抵原借款人）；对齐双轨把关与跨 `correction` / 批次占用拦截冲销（`outbound_loan_repayment_reversal`）。
   - **合同工程款实付抵扣借款（`PaymentExecutionOutboundLoanOffset` & `PaymentExecutionOutboundLoanOffsetSlice`）**：在合同付款「登记实际付款」时支持「实际打款 + 抵扣对外出借借款」组合冲抵合同应付，**允许 `实际打款 = 0 元` 的全额抵扣**（不扣银行/现金余额、免选来源批次，严禁把借款人抵成负余额/超收）；默认自动高亮匹配与合同签约方同名的借款人（出纳/财务主管填说明直接办理）；支持**跨名选关联借款人**（必填跨名扣款依据、选传确认单，**仅限 `finance_director` 本人登录密码二次确认办理**，出纳不可直接提交跨名抵扣，保证实付+抵扣+内部往来单事务原子落账）。跨口袋抵扣按当前确定性 FIFO 切片持久化原出借口袋——凡甲公司出借、乙公司合同实付抵扣的切片，同事务自动聚合写入 `InterEntityRelationshipEntry(entryKind = 'outbound_loan_offset')` 记「乙公司欠甲公司」；公共现金/外部渠道/同公司不强挂跨公司欠条、仅切片留痕。合同实付走统一财务更正/冲销时，抵扣记录与关联 `InterEntityRelationshipEntry(entryKind = 'outbound_loan_offset_reversal')` 同事务联动回滚并重算 FIFO 余额。
   - **坏账核销转损失（`/outbound-loan-write-offs/*`）**：针对单笔出借来源的剩余可核销本金发起部分或全额核销（必填原因、选传佐证；发前受 `pendingWriteOffYuan` 防并发超额占额保护），必经挂项目 4 岗（`项目经理 → 综合部主管 → 财务主管 → 总经理/董事长二选一`）/ 未挂项目 3 岗串联审批；终审通过后**不动资金账户余额**、永久扣减待收回本金，并按原出借归属自动落账：挂已建经营账项目的写入 `OperatingFact(factKind = 'outbound_loan_write_off')` + `OperatingImpactEntry(impactKind = 'confirmed_cost', costCategoryCode = 'bad_debt_loss')`（公司对公户且为项目有效参与公司时双计项目合并与该公司分账，公共现金/外部渠道仅计项目合并成本不强挂单一公司）；未挂项目的归入公司日常坏账损失、绝不污染任何项目经营成本；日后追回按「营业外收入」记账。
   - **同人双向往来识别与显式互抵（`/loan-bilateral-offsets/*`）**：同一 `counterpartyKey` 同时存在借出与外部借入净余额时，**默认严格分列、绝不静默自动冲抵**，台账醒目提示双向往来与参考净差额；需要冲账时发起「同人双向显式互抵」（5 态，不动资金余额，必填依据/选传确认单，`finance_director` 密码确认一步生效、`finance_staff` 提交待主管复核），金额硬控 `<= min(借出净待还, 借入扣除在途正式归还占额后的可抵扣剩余)`，生效后同步注入借出侧减债池与 `#783` 借入侧已归还池（并由升级后的 `jg_registered_principal_return_application_check()` 数据库触发器双护栏防超还），支持 `finance_director` 密码确认冲销并自动重算双边 FIFO。
   - **统一借款总台账（`/借款总台账`，`/loan-ledgers/*`）**：在「资金管理」导航下设独立一级入口，顶部总览严格分列「应收借款总额（对外出借 + 员工暂支，含逾期笔数与金额红标）」「应付借入总额（外部垫资借入）」与「双向往来提醒条」；下方设 **4 个主 Tab**——① **别人欠我们（对外出借）**、② **员工欠我们（暂支备用金）**、③ **我们欠别人（外部垫资借入）**、④ **公司内部互转借款**（明示公司内部左右口袋往来，**严格隔离不计入上方对外应收/应付总额**）。

---

## 四、接管基准日防错、三类历史收款补录与营业外收入（`2026-12-10` Epic `#687` + `HIS-01`–`HIS-12`）

### 4.1 历史合同与无合同历史费用接管（`HIS-01`–`HIS-12`, `#618`, `#665`–`#669`, `#682`）

- **彻底去除用户侧 A/B/C 分级（`HIS-02` & `#618`）**：接管与经营账全面简化为**「已确认 / 待核对」**两态，绝不允许把资料不完整记录自动升级成正式事实。
- **三类历史合同接管 4 步串联接力（`HIS-01`, `HIS-03`–`HIS-09`, `#665`–`#669`, `#682`, `2026-12-23` 迁移 `#416`）**：
  - ① 合同部（`contract_staff`/`contract_director`）录入基础信息、金额/税务、历史累计结算与已签扫描件（**合同员阶段禁设非零期初已付/已收**，直接付款合同历史已结锁 `0`），提交进入 `pending_cashier` 通知出纳 → ② 出纳（`finance_staff`，`contract.takeover.cashier.submit`）只填历史实际收付（`表内/表外` 填历史已付，`对上` 对称填施工企业付我方历史已收，支持 `0` 元确认与如实表达超付/超收及未结算预付款，`HIS-07`）+ 密码二次确认推进至 `pending_finance_review`（可退回合同员 `needs_supplement`）→ ③ 财务主管（`finance_director`，`contract.takeover.finance_facts.confirm`）只读核对金额与出纳填报信息（严禁篡改任何金额），确认推进至 `pending_review`，支持定向退回出纳或合同员（默认退回出纳）→ ④ **`contract_director` 复核确认归档生效并自动触发项目经营建账**，支持定向退回合同员或出纳（默认退回合同员）。旧版写入口 `/contract-takeovers/*` 统一封堵返回 `410 Gone`。
  - 未知保持原阶段不填假 `0`；接管后新结算与历史已付自然衔接后续累计；税务空值允许直接补齐，已填错由合同部提修订、主管复核。
- **历史无合同费用与离线补录闭环（`HIS-10`–`HIS-12`, `#635`, `#704`, `2026-12-23`）**：项目级与公司级历史无合同费用由**出纳（`finance_staff`）与综合部主管（`comprehensive_director`）**录入（`history_expense.manage`），由**财务主管（`finance_director`）**核实、确认、激活与更正（`finance_accountant` 会计全量只读）；启用前历史已付**不重复扣减开账日资金余额**（`#704` 打通 `included_in_opening` 历史挂账费用核销通道）。
- **施工企业外部结算分工（`2026-12-23`）**：表外施工企业结算事实（`project.affiliate_settlement_fact.*`）统一收归**合同员（`contract_staff`）与合同部主管（`contract_director`）录入、合同部主管复核确认**（主管自录须填自审原因 + 密码确认留痕），彻底清理会计写权（旧版独立上游结算入口已随业主结算与已签结算合并收口下线）。

### 4.2 统一日期三态防错底线与三类收款闭环（`2026-12-10` `#688`–`#690`）

以目标资金账户**最新一条已确认平衡登记（`FundAccountBalanceRegistration.status = 'confirmed'`）的核对日 `asOfDate`** 为动态锚点（严禁写死 `version = 1` 期初日），三端（前端、服务层、SQL 约束/触发器）强制锁死：

| 收款日期 vs `latestConfirmed.asOfDate` | 系统强制口径 (`openingTreatment`) | 余额与资金池效果 |
| --- | --- | --- |
| **`receivedOn < current.asOfDate`** | 锁死 **`included_in_opening`（已含在当前核对余额内）** | 仅记台账、经营账/营业外收入或待归还本金，**严禁改动账户余额或新建来源批次** |
| **`receivedOn === current.asOfDate`** | 允许二选一（盘点前已含 `included_in_opening` / 盘点后实收 `post_opening_add`） | 按所选口径处理 |
| **`receivedOn > current.asOfDate`** | 锁死 **`post_opening_add`（核对后实收）**（注：余额未知 `balanceYuan IS NULL` 时禁用实收、仅放行已含期初） | 实时增加资金账户余额并创建 `FundAccountSourceBatch` |

- **5 态状态机、对上收款纳入与双轨权限**：对上合同工程款（`affiliate_remittance_to_company`）与项目现金回流、垫资/借款、营业外收入统一受上述动态 `latestConfirmed.asOfDate` 三态日期防错约束（其中对上合同工程款收款采用一步确认直生效模型，更正走 `OPS-09` 反转+重登资金联动）；三类独立历史收款支持 `pending_review | returned | confirmed | reversed | cancelled` 5 态与 `anchorAsOfDate` 冻结，出纳被退回重提锁死原期初口径或主动执行「作废放弃（`cancelled`）」；**`included_in_opening` 直接生效轨由 `comprehensive_director`（公共现金）或 `finance_director`（双方）强制本人密码二次确认**；`finance_staff` 协助补录进入 `pending_review` 待 `finance_director` 复核。
- **三大收款业务具体口径**：
  1. **项目现金回流（`public_cash`，`2026-12-08` & `2026-12-10`）**：`回流对应金额 = 实收现金 + 手续费`（手续费可为 `0`），不计「待归还本金」不虚增收入；可选同步冲减原成本（表内同减项目+我方公司，表外仅减项目，手续费单记项目成本）；`included_in_opening` 严禁穿透 `actualFunds.confirmedProjectInflowsCents`；支持具名现金保管人直接冲销（但对应回流批次已有资金占用时拦截整笔冲销）。
  2. **垫资 / 借款（公共现金 + 启用我方公司对公户，Epic `#783` 替代旧三态）**：仅管本金与出资方，新建与退回重提统一按原借入全额记账（移除旧「未归还 / 部分已还 / 全额还清」三态与接管前已还总额入参，存量旧历史已还字段仅保留只读兼容）；历史模式（`included_in_opening`）一律禁止选 `unknown`（出资方待核对），个人/其他出资方提供已有名称下拉联想防写重拆账；与 **`company_owned` 公司自有本金硬隔离**（数据库触发器禁改删、禁止冲销）；冲销前须按 `RegisteredPrincipalContributorLock -> RegisteredPrincipalReturnSource` 顺序加锁防并发竞态，且不拦截仅被滚动补录冲抵的原借入单冲销。
  3. **营业外收入（公共现金 + 启用我方公司对公户，`记法 B`）**：覆盖废料变卖、违约金、保险理赔、补贴退税、利息等（整分 `amountCents > 0`），绝不进待归还本金；采用所有者拍板 **记法 B**：项目+公司对公户同步计入项目合并与该收款公司分账营业外收入，项目+公共现金仅计项目合并、不强挂任何公司；公司日常（`projectId IS NULL`）不进任何项目账（来源批次写 `'company_daily'`）；无项目普通垫资维持 `'pending'` 统筹池不变。
- **公司对公户银行手续费与银行扣费闭环（`2026-12-14` Epic `#787` / `#788`–`#790`，详见 `docs/specs/2026-12-14-company-bank-fee-accounting.md`）**：
  - **双入口统一权威表（`BankFeeRegistration` + `BankFeeSourceAllocation`，严禁公共现金）**：① **对公户出款链路随单选填「银行手续费（元，默认 0）」**（合同实付、统一资金办理工作台含单笔/批量整批 1 笔/员工暂支放款、资金转款公司转现金与公司间互转 V2、本金归还实付、线下已付补录，以及新增的**对外出借放款 `outbound_loan_disbursement` 与对外出借补录实扣 `outbound_loan_backfill`**，选中公共现金自动隐藏），仅扣我方转出对公户余额，绝不计入收款方/合同/结算/借款人/转入账户金额；② **资金账户 → 各公司资金「登记银行扣费」独立全屏工作页**（`/资金账户/银行扣费/新建`、`:id/修改`、`:id`），覆盖账户管理月费、网银/U盾年费、短信服务费、电子回单费、转账手续费补录及其他银行直接扣费。
  - **统一归属与免审批口径**：全部归属「公司日常 / 财务费用」，**绝不写入 `OperatingImpactEntry` 或摊进具体项目成本**，不走董事长/总经理事前审批；核对日后实扣（`post_opening_deduct`）由出纳/财务主管免复核一步生效（无金额阈值），按 `company_daily → pending → 其余可用批次` 自动扣减并支持展开手工微调；核对日前已含期初（`included_in_opening`，不动余额）沿用双轨（财务主管密码二次确认一步生效，出纳提交进入 `pending_review` 待财务主管复核并聚合至待办横幅）；会计与管理层全量只读。
  - **冲销与原单联动**：财务主管本人密码二次确认可单独冲销并精准回补原来源后代批次（跨 `correction` 余额更正硬拦截）；原业务真实退款保留手续费，线下已付补录整单冲销作废时自动联动冲销关联手续费。

---

## 五、特殊经营机制与导出红线（`#108`, `2026-12-29` 拍板收口）

- **已退场独立子台账（2026-12-29 决策 1、3 & 4）**：
  - 独立「清分对账 / 施工企业扣款对账」（`#275` `/清分工作台`，`clearing` / `affiliate-clearing-authority`）、「项目必要支出预留」（`#279` `/必要费用准备`）、「项目资金争议冻结」（`#280` `/一般争议资金`）、独立多场景「历史经营接管」（`/历史经营接管`）与旧财务接管（`historical-financial-takeover`）已按业务所有者拍板正式下线；底层数据库表保留不删以维护历史追溯与数据库触发器完整性，项目经营投影、付款计划与财务报表中的 `estimatedClearingExpenseCents`、`necessaryExpenseReserveCents/Yuan` 与争议冻结字段继续保持 `"0"` 零值兼容输出，施工企业实际扣费继续统一由现役 `/项目经营 → 施工企业实际扣费` 维护。
  - **现役保留**：项目级与公司级**「历史费用核实入账」（`HIS-10`–`HIS-12`，`/历史费用核实入账`，`HistoryExpenseService` / `CompanyHistoryExpenseService`）**继续完整运行，并沿用 `OperatingTakeoverBatch` 底座与 `historical_expense` 场景复核待办。
- **经营只读投影与 CSV 导出预算护栏（`#108` & `#558`）**：使用 PostgreSQL `Repeatable Read` 快照、500 项目上限、总工作预算 2 万条事实 / 10 万条影响 / 64 MiB 及受限分支 2 万 / 4 万 / 8 MiB，支持 `rowStatus`、时间范围过滤及 `fundedAmountCents` 历史兼容，并在 `#558` 增加 TOAST 列级预算预检与水位缓存防止内存溢出。

---

## 六、集团资金池、内部银行净头寸、自动扣减与老项目存量三通道（`2026-12-18` Phase 2，迁移 `#408` & `#409`）

1. **公共现金统一池、全站自动扣减与同账户跨项目放行（迁移 `#408`）**：
   - 共享确定性分摊引擎（`packages/shared-domain/src/fund-source-auto-allocation.ts`）与后端 6 条出款链路（合同实付、单笔/批量报销与采购实付、员工暂支放款、线下已付补录、对外出借放款/补录、待补合同暂付款实付）全面支持免手选来源批次自动分摊（`autoAllocateSources: true` 或省略 `sourceAllocations` 时于持锁事务内按 `本项目专款 → 统筹/滚存池 pending → 公司日常池 company_daily → 同账户其余项目专款（FIFO）` 满额扣减，同时完整兼容手工展开微调）；
   - 数据库触发器与服务层放开 `public_cash` 及同公司对公户对 `company_daily` 与同账户其他项目批次的物理拦截（跨项目余缺交由项目内部银行总表统一核算），**严守跨法人公司代付红线**（付款公司 !== 原签约债务公司时仍严格锁定本项目已知专款或本公司自有本金，并照常生成 `InterEntityRelationshipEntry(proxy_payment)`）；
   - 前端全站出款面板对 `public_cash` 默认仅显示合并单一可用总余额并折叠来源批次，对 `company` 默认开启系统自动顺序扣减并折叠来源拆解，保留手工微调折叠入口。
2. **《集团资金池与项目内部银行总表》（`/资金账户/内部银行总表`，`/fund-account-internal-bank/*`）**：
   - 纯读侧实时确定性聚合投影（严格开放 `FINANCE_REPORTS_READ_ROLE_KEYS` 7 个全局只读岗位：财务三岗、`comprehensive_director`、`chairman`、`general_manager`、`deputy_general_manager` 只读查阅与 `.xlsx` 导出，**严禁包含 `super_admin` 与纯项目级岗位**）：上半区列示全部启用中我方对公户与公共现金实盘余额（`physicalTotalBalanceYuan`），下半区按项目实时核算期间实收进池（排除 `included_in_opening`）、从池实付（合同实付仅计实打现金 `cashPaidCents`，不含对外出借抵扣）、期间净头寸与含期初归属综合净头寸（正数「存池结余（+）」、负数「占用资金池（-）」），支持点击项目下钻逐笔流水与原单跳转；
   - 顶部账实强校验恒等式：`物理资金实盘总余额 === ① 各项目综合净头寸 + ② 公司日常收支净额 + ③ 外部借入净未还 − 对外出借/暂支净未收 + ④ 公司统筹池与期初未分配基准余额（含统筹资金入账 `CompanyPoolReceipt` 与无项目混池现金回流）`；精准勾稽至分，`0.00` 展示绿标「总分一致 · 账实严丝合缝」，非零（如在途转款冻结、跨日截断互转或未知余额账户）如实列明原因绝不凑平。
3. **历史存量与老项目三通道（迁移 `#409`）**：
   - **通道 1 · 合同冲抵系统外老项目旧欠核销（`ContractLegacyDebtOffset`，`/合同管理/老项目旧欠抵扣/*`）**：严守「三不改一精准」——绝不修改原合同纸面已结/已付总额与应付余额、绝不动任何银行或公共现金余额、生效后精准投影扣减该新项目经营总账 `confirmed_cost`（表内合同同步扣减 `linkedCompanyEntityId` 公司分账成本）；事务锁内执行防负成本硬护栏（累计核销 + 冲减原成本类现金回流 ≤ 合同累计有效已确认结算成本）；5 态状态机，综合部/合同部/财务可提交，**`finance_director`（财务主管）复核通过即生效**（自审及冲销须本人登录密码二次确认），会计与高管只读，合同详情页显式展示「纸面已结 − 抵扣老项目旧欠 = 本项目真实成本」。
   - **通道 2 · 系统外老项目回款 / 公司统筹自有资金入账（`CompanyPoolReceipt`，`/资金账户/统筹资金入账/*`）**：5 态状态机，覆盖老项目回款、公司自有统筹注入与其他统筹资金，执行动态 `latestConfirmed.asOfDate` 三态防错与双轨把关；`post_opening_add` 生效时实时增加目标账户余额并建 `projectStatus = 'pending', projectId = null` 统筹池批次（全站出款可用），**绝不生成外部借款/待还本金、绝不写入任何系统新项目利润**；支持跨 `correction` / 批次占用防线密码确认冲销，完整接入资金明细账（`company_pool_receipt` / `company_pool_receipt_reversal`）与内部银行总表桶 ④。
   - **通道 3 · 多项目混池现金回流升级（`ProjectCashReturnRegistration.attributionScope`）**：扩展 `attributionScope: 'project' | 'company_pool'` 与可空 `projectId`（数据库 CHECK 保证 `company_pool => projectId IS NULL AND sourceKind = 'other' AND reduceOriginalCost = false`）；混池回流无需绑定单一项目，实收现金进入公共现金 `projectStatus = 'pending'` 统筹池、手续费记公司日常资金费用（不强挂任何单一项目经营成本），同步接入内部银行总表桶 ④ 保证账实勾稽 `0.00`。

---

## 七、P0 账表修平基线、老板 4 张决策总表与实付冲销闭环（`2026-12-18` Phase 1 & Phase 3，迁移 `#407` & `#410`）

1. **Phase 1 P0 账表修平基线（`#846`，迁移 `#407`）**：
   - **公司替项目垫资调减防虚增（`RegisteredPaymentProjectAdvanceAdjustment`）**：合同实付发生向下更正（`payment_correction`）或退款（`payment_refund`）时，同事务追加只增调减事实并由升级后的 `jg_registered_principal_return_application_check()` 在数据库层扣除，防止待归还本金虚高或超额发起归还；
   - **跨公司代付反向冲减（`InterEntityRelationshipEntry.entryKind = 'proxy_payment_reversal'`）**：合同实付向下更正或退款同步冲减原 `proxy_payment` 跨公司代付债，数据库触发器硬锁「累计冲减 + 已还/在途 `CompanyTransfer` 占用 ≤ 原代付额」；
   - **待补合同暂付款资金账户实时联动**：`TemporaryContractAdvanceExecution` 与 `TemporaryContractAdvanceRefund` 补充资金账户关联与 `temporary_contract_advance_payment` / `temporary_contract_advance_refund` 明细流水口径（完整支持 `not_included` 扣减/回补与 `included_in_opening` 不动余额）；
   - **跨公司对外出借抵扣债纳入公司互转归还闭环**：升级 `company_transfer_debt_limit()` 与 `jg_company_repayment_ownership_date()`，使 `outbound_loan_offset` 跨公司债与 `proxy_payment` 同等支持通过公司互转 V2 归还并受归属日期护栏保护。
2. **老板 4 张核心财务决策总表（Phase 3，`/财务报表中心`，`/finance-reports/*`，与 `/资金账户/内部银行总表` 构成五表闭环）**：
   - 面向 `FINANCE_REPORTS_READ_ROLE_KEYS` 7 个全局只读岗位（`chairman`、`general_manager`、`deputy_general_manager`、`finance_director`、`finance_staff`、`finance_accountant`、`comprehensive_director`，**严禁包含 `super_admin` 与纯项目级岗位**）的只读经营决策总表中心（全部支持多维筛选与标准 `.xlsx` 导出，零业务写入）：
     1. **往来方全局对账总表（`counterparties`）**：跨项目统一汇总各供应商/施工企业/合作方与个人往来的应收、应付、已付、对外出借抵扣、老项目旧欠核销及净余额，支持点击下钻逐项目明细与原单；
     2. **项目汇总对比总表（`projects`）**：跨项目横向对比业主确认收入、项目营业外收入、扣除老项目旧欠抵扣后的真实已确认成本、当前经营盈亏与内部银行净头寸；
     3. **公司资金矩阵总表（`companies`）**：N×N 矩阵全景展示我方各参与公司间互转借款、代付及对外出借跨公司抵扣形成的双边债权债务与净欠款结算建议；
     4. **公司统筹费用与日常支出总表（`overhead`）**：集中归集公司日常报销、银行手续费、非项目营业外收支、统筹资金入账与混池现金回流等 6 项核心指标及月度/近期明细，严禁与项目经营成本混淆。
3. **正式本金归还实付冲销闭环（Phase 3，迁移 `#410`，`POST /fund-accounts/principal-returns/applications/:id/payments/:paymentId/reverse`）**：
   - **权限与二次确认**：对公户归还实付冲销仅限活跃全局 `finance_director`；公共现金归还实付冲销仅限在任 `comprehensive_director`（公共现金保管人）或 `finance_director`；均须填写冲销作废原因并经本人登录密码二次确认，前端采用 `*WithCapability` 能力二次核验；
   - **跨更正防线与原子回补**：服务层（复用 `hasSubsequentConfirmedCorrection`）与数据库 `DEFERRABLE` 约束触发器（`jg_principal_return_reversal_check`）双层拦截该笔实付后存在已确认 `correction` 余额更正或存在 `pending_review` 更正的冲销请求；通过校验后在 `Serializable` 事务内原子标记 `RegisteredPrincipalReturnPayment.status = 'reversed'`、写入 `RegisteredPrincipalReturnCommand(action = 'reverse_payment')`、新建 `principal_return_reversal`（本金归还冲销回补）资金登记并按递归血缘精准回补原扣减后代来源批次与账户余额、同步回退原归还申请 `paidYuan` 与状态（恢复为 `approved` 或 `partially_paid`）及出资方滚动待归还本金，写审计日志并同步映射至资金明细账与内部银行总表（外部借入归还侧净抵扣，保持账实勾稽 `0.00`）。
4. **常规费用报销实付冲销闭环（Phase 3，迁移 `#410`，`POST /expense-claims/:claimId/payment-executions/:executionId/reverse`）**：
   - **适用范围与账户权限硬边界**：专用于常规费用报销（`claimType = 'reimbursement'`，涵盖单笔实付与合并批量实付生成的单张实付记录；`incidental_expense` 继续使用既有退款/金额更正闭环）；对公户报销实付冲销**严格仅限** `finance_director` 密码二次确认，公共现金报销实付冲销**严格仅限**在任 `comprehensive_director`（公共现金保管人）密码二次确认；
   - **防破坏硬拦截**：严禁对已存在生效 `PaymentExecutionRefund` 退款、已关联活跃 `CompanyTransfer` 代付归还、已关联生效公共现金成本归属确认、或核对日后实扣且已跨后续已确认 `correction` 余额更正的实付执行冲销；数据库触发器同时禁止向已冲销实付追加退款，并在采购批次付款容量核算中自动剔除已冲销实付；
   - **原子回补与可重付**：核对日后实扣（`not_included`）同事务新建 `expense_payment_reversal`（报销实付冲销回补）资金登记并精准回补原账户余额与原来源后代批次；核对日前已含期初（`included_in_opening`）冲销严格不改动账户余额；均同步回退 `ExpenseClaim.fundedAmountCents` 与单据状态（恢复至 `approved_pending_payment` 或 `partially_paid` 以便重新办理实付）、按需追加经营总账红冲分录、写审计日志并同步映射至资金明细账与内部银行总表（出款侧净抵扣，保持账实勾稽 `0.00`）。
