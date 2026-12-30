# 项目资金计划表正式规格（Phase 0 定稿）

| 项目 | 内容 |
| --- | --- |
| 日期 | 2026-12-18 |
| 决策来源 | 业务所有者全盘确认（14 项核心规则逐项敲定） |
| 适用范围 | 单项目多笔已签合同付款打包编报、拟出款账户与分层双口径余额测算、合同类型并集动态审批（2026-12-23 起按全站串联审批基线收口，兼容旧在途并联单）、批后分流实付、跨周持续有效与一次性撤回未付余款、A4 多页脱敏汇总审批单 PDF |
| 变更分档 | **T1**（资金与不可逆：涉及 `PaymentPlan` / `PaymentPlanItem` 迁移、`PaymentRequest.paymentPlanId` 绑定与单一占额真相、3 个实付数据库权威函数升级、余额分层裁剪脱敏与私有 PDF 鉴权） |
| 阶段 0 前置基线 | 迁移 `#411`（`20261218050000_allow_direct_and_affiliate_payment_remainder_withdrawal`）、表外已签结算排序修复、`docs/specs/approvals-and-notifications.md` 合同付款 6 岗对齐 |
| 关联活文档 | [`docs/specs/contracts-and-settlements.md`](contracts-and-settlements.md)、[`docs/specs/operating-ledger-and-funds.md`](operating-ledger-and-funds.md)、[`docs/specs/approvals-and-notifications.md`](approvals-and-notifications.md)、[`docs/specs/organization-roles-and-access.md`](organization-roles-and-access.md) |

---

## 一、定位与一期业务范围

### 1.1 打包范围与双板块严格隔离

1. **一期聚焦已签合同付款**：《项目资金计划表》用于按单个项目打包多笔**已签合同付款需求**，合并走一次审批（2026-12-18 首发为动态并联，2026-12-23 起按全站串联审批基线收口为动态串联，兼容在途旧并联单），批后按既有实付链路分流执行。
2. **表内 / 表外分块展示、分别小计、绝不混算**：同一张计划表内清晰划分为两个独立板块，各自汇总小计，严禁将我方公司付款金额与施工企业付款金额合并加总：
   - **板块一 · 我方公司付款（表内合同，`paymentSubjectType = 'our_company'`）**：
     - 已签结算付款（`signed_settlement`）；
     - 合同预付款（`contract_advance`，沿用合同总额硬上限与 30% 重点关注预警基数）；
     - 按合同直接付款（`contract_due`，含冻结付款阶段与文本付款约定）。
   - **板块二 · 施工企业付款（表外合同，`paymentSubjectType = 'affiliate'`）**：
     - 仅限表外已签结算（`outside_fact` `signed_settlement`）、表外结算事实（`affiliate_settlement_fact`）与表外直接付款合同（`affiliate_direct_payment`）；
     - **表外严禁新增预付款**；
     - **自营项目（`self_operated`）自动隐藏表外板块**及施工企业留存资金对照区。
3. **预留扩展口**：数据模型与明细项结构预留未来扩展非合同付款（如零星材料、综合采购、报销等）的扩展口，但一期不纳入。
4. **终审口径不降级**：暂不做「小额免老板审批」，所有《项目资金计划表》一律进入董事长 / 总经理二选一终审。

---

## 二、编制颗粒度、周期与岗位权限

### 2.1 颗粒度与周期

5. **单项目独立编表**：每张《项目资金计划表》严格归属**单个项目**，不允许跨项目混编在同一张计划表内。
6. **周期与同周多批**：
   - 默认按**周**编制，同时支持**半月 / 月 / 自定义起止日期**；
   - 同一项目同一周期（含同一周内）**允许多批**编制与提交（例如周中追加紧急计划），各批次独立编号、独立审批、共享合同级占额真相。

### 2.2 编制提交权限与职责分离（SoD）

7. **允许编制、保存草稿、提交、撤回与驳回修改重提的岗位**：
   - **项目侧**：项目经理（`project_manager`）、综合部主管（`comprehensive_director`）、综合部职员（`comprehensive_staff`）、合同部主管（`contract_director`）、合同员（`contract_staff`）；
   - **财务侧**：财务主管（`finance_director`）。
8. **职责分离（SoD）红线**：
   - **明确移出出纳（`finance_staff`）的建表权**：出纳不具备创建、编辑、提交或撤回《项目资金计划表》的权限，仅负责批后登记公司对公户实付，守住「编报与打款分离」底线；
   - 会计（`finance_accountant`）全量只读，不建表、不审批、不实付；
   - `super_admin` 仅做技术运维，绝不参与计划编报与业务审批。

---

## 三、拟出款账户与表头双口径余额测算

### 3.1 表内拟出款账户选择

9. **表内逐行必选拟出款账户**：
   - 表内每一条明细行均须指定一个**拟出款账户**（限定为当前启用中的我方公司对公账户或公共现金账户）；
   - 选择表内合同时，系统默认带出该合同签约我方公司对应的启用对公账户，允许编制人在启用账户范围内按需改选；
   - 表外（施工企业付款）明细不选我方公司拟出款账户。

### 3.2 分层可见与后端严格裁剪（脱敏红线）

> **安全原则**：余额可见性必须在后端 API 严格按当前用户有效角色裁剪；对无权查看余额的角色，接口必须标记为隐藏状态（如 `balanceVisibility: "hidden"`）且**绝不下发任何账户实时余额或测算剩余数值**，禁止仅靠前端隐藏。

| 角色分组 | 表内按拟出款账户小计 | 表内账户实时余额 & 双口径测算 | 本项目施工企业留存资金参考 |
| --- | --- | --- | --- |
| **财务部**（`finance_director` / `finance_accountant` / `finance_staff`）、**综合部主管**（`comprehensive_director`）、**三高管**（`chairman` / `general_manager` / `deputy_general_manager`） | 可见 | **可见（完整双口径）** | **可见**（非自营项目） |
| **项目经理**（`project_manager`）、**合同部主管**（`contract_director`） | 可见 | **不可见（后端脱敏不下发）** | **可见（限本项目，非自营项目）** |
| **合同员**（`contract_staff`）、**综合部职员**（`comprehensive_staff`）、**物资部主管**（`material_director`） | 可见 | **不可见（后端脱敏不下发）** | **不可见（后端脱敏不下发）** |

### 3.3 表内双口径余额测算规则

10. **对有权查看余额的角色**，表头按本表涉及的每个拟出款账户并列展示两套测算口径：
    - **口径一 · 仅扣本期计划预计剩余**：`账户当前可用余额 − 本期计划该账户拟付合计`；
    - **口径二 · 综合净剩余**：`账户当前可用余额 − 本期计划该账户拟付合计 − 全站同账户既有已批待付总额 − 全站同账户其他在审资金计划占额`。
11. **边界状态与非阻断告警**：
    - **余额未知**：账户尚未完成余额登记时，明确标示 **「待登记」**，**绝不当作 `0` 参与减法误导决策**；
    - **待复核更正**：账户存在待财务主管复核的财务更正记录时，**标红告警**提示账面余额可能变动；
    - **余量不足**：预计剩余或综合净剩余 `< 0` 时，**标红提醒但不强阻断提交或审批**（允许先完成审批，批后再行资金调拨或筹款后实付）。

### 3.4 表外施工企业留存资金参考

12. **非自营项目表外对照区**：
    - 向有权角色对照展示本项目施工企业账上留存资金，以及**冻结 / 预留 / 争议金额**与**既有表外已批待付参考**；
    - 当施工企业对上收款、扣款或对外实付等基础资料未补全时，明确标示 **「资料待补充，仅含已确认口径」**；
    - 自营项目隐藏整块表外板块与施工企业留存资金参考。

---

## 四、并联审批岗位合并与驳回规则

> **2026-12-23 串联审批基线收口说明**：本文档原于 2026-12-18 按「合同类型并集动态并联审批」定稿；自 `2026-12-23` 全站 17 类审批串联改造生效起，新提交及退回重提的《项目资金计划表》（`payment_plan.approve`）统一按**动态串联（`executionMode: "serial"`，`项目经理`排第 1 棒）**依次逐岗推进，节点 `K >= 1` 支持「退回原制单人 / 退回上一节点重审（`return_to_previous`）」驳回二选一；上线前在途旧并联单（`executionMode: "parallel"`）继续按冻结实例无缝办结（详见 [`approvals-and-notifications.md`](approvals-and-notifications.md)）。本节保留原始标题与锚点以维持历史引用兼容。

### 4.1 合同类型并集动态并联岗位

13. **自动合并审批岗位、每人每轮仅签 1 次（2026-12-23 起依次串联，兼容在途旧并联单）**：提交审批时，系统根据计划表内全部明细涉及的合同类型自动计算所需审批岗位并集，按固定串联顺序依次推给各岗位独立签批 1 次（`项目经理` → 条件并入专业主管 → `合同部主管` → `财务主管` → `副总经理` → `董事长 / 总经理`二选一）：
    - **固定必经 5 岗**：
      1. `项目经理`（`project_manager`，串联第 1 棒）
      2. `合同部主管`（`contract_director`）
      3. `财务主管`（`finance_director`）
      4. `副总经理`（`deputy_general_manager`）
      5. `董事长 / 总经理`（`chairman` / `general_manager`，二选一 OR-sign）
    - **条件并入岗位**（串联时排在`项目经理`之后、`合同部主管`之前）：
      - 计划内含任意「材料采购 / 机械租赁」类合同（`material_purchase` / `equipment_rental`）→ 自动并入 **`物资部主管`（`material_director`）**；
      - 计划内含任意「劳务分包 / 专业分包 / 其他合同（`other`）/ 直接付款合同（`general_direct_payment`）」类合同 → 自动并入 **`综合部主管`（`comprehensive_director`）**；
      - 同时包含上述两类合同时，两岗依次并入（本轮共 7 岗串联；历史在途并联单维持原 7 岗并联冻结口径）。

### 4.2 审批引擎治理与驳回重提

14. **全面复用现行审批引擎治理能力**：
    - **签名冻结**：同意签批必须使用本人手写签名并在审批日志中冻结快照；一人兼多岗逐岗独立办理；
    - **本人发起自审**：发起人/提交人审批自己节点时，必须填写自审原因并输入本人当前登录密码二次核验；
    - **流转治理**：完整支持转审（Transfer）、临时委托（Delegation）、缺岗拦截（「待配置」不自动跳过）、人工手动短信催办（1 分钟共享冷却）、工作日 `09:30 / 14:30` 合并汇总短信与驳回即时短信，以及离职/调岗交接校验；
    - **审批中禁改表与驳回保留明细**：
      - 审批进行中不允许任何审批人原地修改明细行或金额；
      - 首节点（节点 `0`）与历史在途并联单驳回即结束本轮审批并退回原制单人；串联节点 `K >= 1` 按 `2026-12-23` 基线支持「驳回二选一」（默认退回原制单人结束本轮，或退回上一节点 `K - 1` 重审 `return_to_previous`）；退回原制单人后**完整保留原明细行**，支持原制单人一键删除、修改单行金额或增补明细后重新提交，触发新一轮完整串联重审（仅保留最新有效轮次审批单，保留全部历史驳回日志）。

---

## 五、数据落地模型（模型 A）、批后执行与汇总 PDF

### 5.1 模型 A：单一占额真相与父审批权威

- **草稿期不占额**：计划表处于 `draft` / `returned_for_revision` / `withdrawn` 状态时，仅在 `PaymentPlan` / `PaymentPlanItem` 维护草稿明细，不占用合同可付容量。
- **提交即原子锁占额**：调用提交接口时，在单个数据库事务内按确定性顺序加锁关联合同/表外合同容量行，逐行校验可付余额（与单笔付款完全同口径），并为每行生成或绑定处于 `approval_pending` 状态的正式子 `PaymentRequest`（通过可空外键 `PaymentRequest.paymentPlanId` 指向父计划 `PaymentPlan.id`），实现与单笔付款**共用单一占额真相**，彻底杜绝重复占额或并发超付。
- **唯一父审批实例**：整张计划表仅创建 1 条 `ApprovalInstance`（`businessType = 'project_fund_plan'`，`flowType = 'payment_plan.approve'`）；子 `PaymentRequest` 不再各自创建独立 `payment.approve` 实例。撤回或驳回时同事务将子 `PaymentRequest` 回退并释放占额。
- **数据库实付守卫原生升级**：阶段 1 迁移原生升级 3 个实付权威数据库函数（`jg_assert_registered_payment_write_authority`、`jg_registered_payment_source_matches`、`jg_guard_approved_request_payment_allocation_v1`）：
  - 当 `PaymentRequest.paymentPlanId IS NULL` 时，100% 保持原单笔 `payment.approve` 校验逻辑不变；
  - 当 `PaymentRequest.paymentPlanId IS NOT NULL` 时，校验父 `PaymentPlan.status = 'approved'`、对应 `PaymentPlanItem` 绑定成立，且存在唯一最新已通过父审批轮次 `ApprovalInstance(businessType='project_fund_plan', flowType='payment_plan.approve', status='approved')`。

### 5.2 批后分流实付、跨周持续有效与余款撤回

- **表内分流**：审批全部通过后，表内子 `PaymentRequest` 进入 `approved_pending_payment`，按实付规则自动进入**出纳（公司对公户）**或**公共现金保管人（综合部主管）**实付待办，完全复用现行分次实付、银行回单上传、合同实付抵扣对外出借、财务更正与退款链路。
- **表外分流**：表外子 `PaymentRequest` 进入 `approved_pending_payment`，出现在项目工作台「施工企业待登记实付」清单中，由有权岗位登记 `ProjectAffiliatePaymentFact` 并经确认核销。
- **跨周持续有效**：已批通过的子付款单**持续有效、可跨周分次实付**，不因计划表周期结束而自动失效。
- **真不付走一次性撤回未付余款**：若某笔明细批后确认不再支付（或仅付部分、余款作罢），统一通过既有**「撤回并调整余款（`withdrawRemainder`）」**写入 `remainingWithdrawnCents`：
  - 阶段 0（迁移 `#411`）已将该能力完整放开至表内 `contract_due` 与表外 `affiliate`（含 `signed_settlement`、`affiliate_settlement_fact`、`affiliate_direct_payment`）；
  - 表内撤回立即释放合同可付占用、停止出纳/现金待办，严禁修改已实付金额；
  - 表外撤回前由服务层与数据库触发器双重校验**不存在待确认（`pending_confirm`）的 `ProjectAffiliatePaymentFact`**，通过后释放表外合同可付占用并禁止再对原申请新增原始施工企业实付事实，严禁改动已确认实付记录。

### 5.3 汇总审批单 PDF 与绝对脱敏红线

- **一份 A4 多页《项目资金计划审批单》PDF**：每张计划表生成 1 份统一归档的 A4 多页汇总审批单 PDF（存放于私有对象存储，走统一鉴权下载、在途水印预览与下载审计日志；终审通过后固化完整审批人手写签名快照）。
- **绝不印余额红线**：**《项目资金计划审批单》PDF 严禁打印任何我方账户实时余额、双口径预计剩余/综合净剩余、以及施工企业账上留存余额**；PDF 仅包含计划抬头、项目与周期、拟出款账户名称及本期计划小计、表内/表外分块明细与小计、以及审批签名区（现行串联 / 历史并联）。
- **单笔穿透查看**：在任意由资金计划表生成的单笔 `PaymentRequest` 详情页点击查看/下载审批单时，后端直接穿透返回所属父计划的《项目资金计划审批单》PDF，并执行一致的权限与下载审计校验。

---

## 六、前置基础与分阶段交付边界

| 阶段 | 核心交付内容 | 状态 |
| --- | --- | --- |
| **阶段 0（前置基础与规格定稿）** | ① 修复 `affiliate-contract-payment-capacity.ts` 表外已签结算误取 `.at(-1)` 改为取最新一期 `[0]` 及回归单测；② 迁移 `#411` + 服务层/读模型放开表内 `contract_due` 与表外 `affiliate` 一次性撤回未付余款（含表外待确认实付双层拦截与容量释放）；③ 修正 `docs/specs/approvals-and-notifications.md` 合同付款补齐 `副总经理`；④ 定稿本文档。 | 本次交付 |
| **阶段 1（核心闭环 MVP）** | `PaymentPlan` / `PaymentPlanItem` / `PaymentRequest.paymentPlanId` 迁移与 3 个实付 DB 函数原生升级；完整编报/候选聚合/分层双口径余额测算/原子提交/并联审批/驳回重提/汇总 PDF 与单笔穿透 API；Web Admin（桌面 + 375px 移动端）计划台账、编报页、详情审阅页与审批中心/出纳工作台来源标识。 | 已上线（2026-12-18） |
| **阶段 1.1（正式台账全口径对齐与入口前置）** | ① 贯彻所有者明确规则：**历史接管经确认进入正式台账后与新签合同一视同仁，不再区分历史接管与新签**；候选聚合统一覆盖正式 `Contract` 表中的我方（`our_company`）与施工企业（`affiliate`）生效合同、`SignedContractSettlement(contractKind='downstream')`、生效 `Settlement`（含已确认期初结算 `HT-OPEN-*`）及 `amountLimitType = 'unlimited'` 不限总额合同；② 迁移 `#413` 扩展 `PaymentPlanItem_subject_source_chk` 支持正式 `Contract(affiliate)`（`signed_settlement` / `settlement` / `contract_due`，继续严禁表外 `contract_advance`），并扩展余款撤回约束与触发器覆盖 `settlement`；③ 在「付款工作台」「付款台账」「项目经营」新增直达入口并在侧边栏「资金与财务」前置「项目资金计划」。 | 本次交付（2026-12-21） |
