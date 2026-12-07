# 建工智管短信多场景纯文字模板、全链路退回/结算通知与超期自动催办规格

- 日期：2026-12-07
- 关联 Issue：#494
- 状态：用户已确认口径（2026-12-07），进入实现阶段
- 约束基线：沿用腾讯云国内短信（`SendSms 2021-01-11`）、纯文字无变量无链接高送达通道；不更换短信供应商，不开通微信公众号；不把真实密钥或生产模板 ID 写入代码仓库。

---

## 1. 目标与背景

建工智管既有待办与催办短信统一采用单一纯文字通用模板（`APPROVAL_SMS_GENERIC_TEMPLATE_ID`，`TemplateParamSet: []`），存在三类实际体验问题：

1. **场景不可区分**：收件人无法从短信辨别是合同、结算、付款、采购、报销还是资金台账，也分不清是“新待办”还是“单据被退回”。
2. **覆盖面仍有缺口**：公司互转审批驳回、零采付款审批驳回、新已签结算（合同员提交复核与主管复核退回）及部分独立审核退回链路尚未接通发起人短信通知。
3. **缺少超期自动催办**：长时间停留在待审批/待办理状态的单据只能依赖人工手动催办，缺少按天自动温和提醒机制。

在保留“零变量、零链接、零双签名（不带 `【】`）、iPhone/安卓一致高送达”的前提下，通过**业务大类纯文字模板路由 + 全链路退回与已签结算覆盖 + 定时超期汇总催办 + 站内退回/超期高亮**解决上述问题。

---

## 2. 模板分类与路由规格

### 2.1 业务大类（6 大类 + 通用兜底）

| 业务域标识 (`domain`) | 覆盖业务范围 |
| --- | --- |
| `contract` | 合同审批、合同补充协议、用章/归档、履约确认、履约范围复核、合同/版式/标准条款模板发布 |
| `settlement` | 已签结算复核与退回、结算归档确认、结算审批、结算例外额度、对上结算/施工企业结算事实确认、结算模板发布 |
| `payment` | 普通付款审批、零采付款审批、出纳付款执行 |
| `procurement` | 零星采购申请、零采收货复核、零采异常终止、实际采购批次、综合采购审批与采购执行 |
| `expense` | 费用报销、借款、项目支出、员工还款、报销放款 |
| `fund_ledger` | 资金执行、公司互转、资金账户余额复核、垫资额度、垫资本金归还、银行流水核验、代付及往来确认、对上合同金额修订、对上到账核销、历史接管/批次/更正、税务事实、无票/票据例外、上游资金/业主与挂靠合同事实确认 |
| `generic` | 员工入职审核等其余事项，以及任意细分模板未配置时的最终兜底 |

### 2.2 场景与环境变量映射（15 条纯文字无变量模板）

每条模板均为国内通知短信，正文以 `建工智管提醒：` 开头（不含 `【】`，由腾讯云自动拼接已报备签名），`TemplateParamSet: []`。

| 场景 (`kind`) | 域 (`domain`) | 环境变量名 | 规范正文 |
| --- | --- | --- | --- |
| 待办 / 人工催办 (`duty`) | `contract` | `APPROVAL_SMS_TEMPLATE_CONTRACT_DUTY_ID` | `建工智管提醒：您有新的合同业务待处理，请登录建工智管查看。` |
| 待办 / 人工催办 (`duty`) | `settlement` | `APPROVAL_SMS_TEMPLATE_SETTLEMENT_DUTY_ID` | `建工智管提醒：您有新的结算业务待处理，请登录建工智管查看。` |
| 待办 / 人工催办 (`duty`) | `payment` | `APPROVAL_SMS_TEMPLATE_PAYMENT_DUTY_ID` | `建工智管提醒：您有新的付款业务待处理，请登录建工智管查看。` |
| 待办 / 人工催办 (`duty`) | `procurement` | `APPROVAL_SMS_TEMPLATE_PROCUREMENT_DUTY_ID` | `建工智管提醒：您有新的采购业务待处理，请登录建工智管查看。` |
| 待办 / 人工催办 (`duty`) | `expense` | `APPROVAL_SMS_TEMPLATE_EXPENSE_DUTY_ID` | `建工智管提醒：您有新的费用报销待处理，请登录建工智管查看。` |
| 待办 / 人工催办 (`duty`) | `fund_ledger` | `APPROVAL_SMS_TEMPLATE_FUND_LEDGER_DUTY_ID` | `建工智管提醒：您有新的资金与台账业务待处理，请登录建工智管查看。` |
| 待办 / 人工催办 (`duty`) | `generic` | `APPROVAL_SMS_GENERIC_TEMPLATE_ID`（沿用现有） | `建工智管提醒：您有待处理事项，请登录建工智管查看。` |
| 退回 / 驳回 (`rejected`) | `contract` | `APPROVAL_SMS_TEMPLATE_CONTRACT_REJECTED_ID` | `建工智管提醒：您提交的合同业务已被退回，请登录建工智管查看原因并处理。` |
| 退回 / 驳回 (`rejected`) | `settlement` | `APPROVAL_SMS_TEMPLATE_SETTLEMENT_REJECTED_ID` | `建工智管提醒：您提交的结算业务已被退回，请登录建工智管查看原因并处理。` |
| 退回 / 驳回 (`rejected`) | `payment` | `APPROVAL_SMS_TEMPLATE_PAYMENT_REJECTED_ID` | `建工智管提醒：您提交的付款业务已被退回，请登录建工智管查看原因并处理。` |
| 退回 / 驳回 (`rejected`) | `procurement` | `APPROVAL_SMS_TEMPLATE_PROCUREMENT_REJECTED_ID` | `建工智管提醒：您提交的采购业务已被退回，请登录建工智管查看原因并处理。` |
| 退回 / 驳回 (`rejected`) | `expense` | `APPROVAL_SMS_TEMPLATE_EXPENSE_REJECTED_ID` | `建工智管提醒：您提交的费用报销已被退回，请登录建工智管查看原因并处理。` |
| 退回 / 驳回 (`rejected`) | `fund_ledger` | `APPROVAL_SMS_TEMPLATE_FUND_LEDGER_REJECTED_ID` | `建工智管提醒：您提交的资金与台账业务已被退回，请登录建工智管查看原因并处理。` |
| 退回 / 驳回 (`rejected`) | `generic` | `APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID` | `建工智管提醒：您提交的业务单据已被退回，请登录建工智管查看原因并处理。` |
| 超期自动催办 (`overdue`) | `generic` | `APPROVAL_SMS_TEMPLATE_OVERDUE_ID` | `建工智管提醒：您有超期未处理的待办事项，请尽快登录建工智管办理。` |

### 2.3 平滑回退与安全护栏

1. **禁止复用旧参数模板 ID**：所有模板解析均拒绝等于 `APPROVAL_SMS_TEMPLATE_ID` 或 `APPROVAL_SMS_RICH_TEMPLATE_ID` 的值，保证永不误传空参数给旧带参模板。
2. **回退顺序**：
   - `duty(domain)` → `APPROVAL_SMS_TEMPLATE_<DOMAIN>_DUTY_ID` → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`
   - `rejected(domain)` → `APPROVAL_SMS_TEMPLATE_<DOMAIN>_REJECTED_ID` → `APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID` → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`
   - `overdue` → `APPROVAL_SMS_TEMPLATE_OVERDUE_ID` → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`
3. **人工手动催办**（审批实例与独立审核）同样按所属业务大类路由到 `duty(domain)`。
4. 短信服务启用门槛仍以 `APPROVAL_SMS_ENABLED=true`、凭证完整及 `APPROVAL_SMS_GENERIC_TEMPLATE_ID` 有效为准；新增模板 ID 为可选增量配置，未过审前不影响正常发送。

---

## 3. 覆盖面补齐规格

### 3.1 既有已接驳回链路的模板分流
- 合同、付款、费用报销、项目支出、零采申请、垫资额度、结算例外额度、综合采购、资金执行、履约确认、实际采购批次等既有 `correction` / 退回通知，全部标记为 `rejected` 场景并携带准确 `domain`。

### 3.2 新增补齐链路
1. **公司互转审批驳回**（`fund_ledger` / `rejected`）：`CompanyTransferService.decide` 执行 `reject`（退回申请人）时，在业务事务内为发起人写入退回通知 outbox，事务提交后异步发送。
2. **零采付款审批驳回 / 退回**（`payment` / `rejected`）：`SpotProcurementPaymentService` 审批 `reject` 与 `return_to_applicant` 时，在业务事务内为申请人写入退回通知 outbox，事务提交后异步发送。
3. **新已签结算流程**（`settlement` / `duty` & `rejected`）：
   - 合同员提交已签结算进入待复核状态时，在业务事务内为所属项目有效 `contract_director` 写入 `settlement / duty` 通知 outbox；
   - 合同部主管复核退回已签结算时，在业务事务内为原提交人/制单人写入 `settlement / rejected` 通知 outbox。
   - 若旧 `SettlementService` 审批驳回/退回入口被调用，同步补齐 `settlement / rejected` 通知。
4. **独立审核退回/驳回统一补齐**：覆盖履约范围复核（`contract`）、零采收货复核（`procurement`）、银行流水核验（`fund_ledger`）、代付及往来确认（`fund_ledger`）、历史接管与历史接管更正（`fund_ledger`）、税务事实复核（`fund_ledger`）、无票及票据例外确认（`fund_ledger`）、资金余额复核（`fund_ledger`）等所有具备系统内发起人且支持退回/驳回的独立审核链路。
   - **安全边界**：员工入职审核（`employee_registration`）申请人在批准前无系统 `User` 账号，保持原安全基线（不伪造用户 ID；若需外部手机号退回通知，作为独立安全评审项另行确认）。

---

## 4. 超期自动催办规格

### 4.1 业务口径
1. **触发阶梯（封顶 3 次）**：待办自进入当前待处理状态起停留满 **24 小时（第 1 天）**、**72 小时（第 3 天）**、**144 小时（第 6 天）** 触发超期资格，超过第 3 档后不再继续催办。
   - 阶梯小时数组支持通过环境变量 `APPROVAL_SMS_OVERDUE_THRESHOLDS_HOURS` 配置，默认 `24,72,144`。
2. **发送窗口**：每日北京时间（`Asia/Shanghai`）**09:30** 统一扫描发送，**周末照常执行**。
   - 支持环境变量 `APPROVAL_SMS_OVERDUE_ENABLED`（默认 `true`，前提仍需 `APPROVAL_SMS_ENABLED=true`）与 `APPROVAL_SMS_OVERDUE_SEND_HOUR_MINUTE`（默认 `09:30`）。
3. **按人每日合并去重**：同一接收人在同一北京时间自然日（`YYYY-MM-DD`）内，无论名下有多少条超期待办，**最多只发送 1 条** `overdue` 汇总短信。
4. **覆盖对象**：仅面向**当前待审批 / 待办理人员**（审批实例当前活跃待审节点有效人员 + 独立审核当前有效待办人员），**不包含**被驳回待修改的发起人。
5. **幂等与失败策略**：
   - 使用 `AuditLog` 持久化记录：
     - 每日按人汇总发送锁与结果：`businessType = "overdue_duty_sms_daily_digest"`，确定性 ID 绑定 `(dateShanghai, recipientId)`，多实例或重启绝不重复发送。
     - 单条待办超期档位消费标记：`businessType = "overdue_duty_sms_tier_consumed"`，确定性 ID 绑定 `(dutyKey, recipientId, tierIndex)`；某条待办的第 `k` 档在某日汇总短信提交（`accepted` 或 `unknown`）后视为已消费，同一待办最多触发 3 档；若当日发送明确 `failed`，不消费档位，次日窗口可重新评估。
   - 遵循全站统一原则：`unknown` 不自动重发，受理不等于送达，不记录手机号或供应商原始错误。

---

## 5. 站内补位规格（Web Admin）

- 在审批中心/待办视图中，对「已退回/已驳回待修改」事项明确标识退回标签并直接展示最近一次退回/驳回原因（已有后端返回字段时直接透出，不新增越权字段）；对停留超过 24 小时的待办事项展示「已超期 X 天」提示标签，方便用户收到纯文字短信登录后第一眼定位。

---

## 6. 验证与安全要求

- 不修改生产数据，不向真实腾讯云外发测试短信；所有自动化测试使用内存/模拟 `ApprovalSmsService`。
- 单元测试覆盖：
  1. 15 模板路由矩阵、逐级回退规则、拒绝复用旧参数模板 ID。
  2. 新增驳回与已签结算通知的事务入队、回滚无残留、去重幂等、提交后派发与 `rejected` 模板选择。
  3. 超期自动催办：`24h/72h/144h` 三档触发与封顶、北京时间 `09:30` 窗口（含周末）、按人每日合并 1 条、排除被驳回发起人、跨重启幂等与失败处理。
- 执行受影响包的 `typecheck`、`lint`、`check:ui`（若涉及 Web）及 `pnpm verify:verification-tier:local`。
