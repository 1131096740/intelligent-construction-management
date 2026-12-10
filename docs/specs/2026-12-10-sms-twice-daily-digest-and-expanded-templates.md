# 建工智管待办短信工作日两次合并汇总、15 条新增纯文字模板与人工催办升级规格

| 项目 | 内容 |
| --- | --- |
| 日期 | 2026-12-10 |
| 决策来源 | 业务所有者 `/grill-me` 全分支逐轮确认（共 14 轮拍板，2026-12-10） |
| 关联 Issue | Epic `#714`（`[1/2]` 后端核心 `#715` T1；`[2/2]` 前端适配 `#716` T2） |
| 变更分档 | 后端核心 **T1**（触碰 `approval/`、`contract/`、`settlement/`、`payment/` 等核心路径，需真库 PG16 隔离验证；**零新增数据库迁移**）；前端文案与状态适配 **T2** |
| 供应商与通道约束 | 沿用腾讯云国内短信（`SendSms 2021-01-11`）、全量纯文字无变量（`TemplateParamSet: []`）、无链接、无 `【】`、含 12 字签名 `【云南署舜建筑有限公司】` 后总长 ≤ 70 字（单条计费）；不更换供应商，不开通公众号，不把真实密钥或模板 ID 写入代码仓库 |

本规格在已确认范围内演进并局部覆盖：
- `docs/specs/2026-11-05-enterprise-simplification-spec.md` 中 `NTF-04`（原“每条新待办独立即时短信”改为工作日两次按人合并汇总；被退回修改通知保持即时）；
- `docs/specs/2026-12-07-sms-domain-templates-rejection-coverage-overdue-reminder.md` 中超期自动催办的周末执行策略（改为工作日 `09:30` 与新待办合并去重、周末静音）及人工手动催办复用 `duty` 模板的路由规则（改为独立 9 条 `remind` 催办模板）。

未触及的既有业务审批规则、站内实时待办、私有文件权限、安全验证码、1 分钟手动催办冷却、全链路退回覆盖及安全审计基线继续生效。

---

## 一、背景与改造目标

建工智管当前在任意审批发起、节点推进或非审批待办产生时均向每位待办人**逐笔即时**发送短信，导致高频审批角色（董事长、总经理、财务总监、合同主管等）每日收到大量文案雷同的通知短信，产生严重通知疲劳与不必要的短信消耗；同时人工点击「短信催办」与常规自动待办共用同一套模板，收件人无法从手机锁屏区分“例行提醒”与“急件催办”。

本次升级实现四大目标：
1. **自动新待办降噪**：全系统自动新待办短信改为**工作日（周一至周五）北京时间 `09:30` 与 `14:30` 按人合并发送**，同一时间点每人永远最多只发 **1 条**短信，周末完全静音。
2. **急件与退回保持即时**：人工点击「短信催办」（含周末）、单据「被退回/驳回修改」通知发起人、安全验证码与安全异常下载告警均保持**立刻发送**。
3. **新待办与超期统一治理**：每条新待办仅在最近一次到点时提醒 1 次（到点前已处理或已被手动催办的自动跳过）；超期自动催办（`24h / 72h / 144h`，封顶 3 次）并入工作日 `09:30` 同一聚合出口，彻底杜绝同一时间点连发两条短信。
4. **纯文字模板精准分层**：在完整保留既有 15 条已生效纯文字模板的基础上，新增 **15 条**纯文字无变量高送达模板（3 条早晚/合并汇总 + 3 条岗位细分待办 + 9 条人工手动催办），并内置逐级平滑回退机制（新模板配齐前无缝回退老模板，不阻塞功能先行上线）。

---

## 二、触发分类与全链路覆盖边界

### 2.1 发送时机总表

| 触发类别 | 发送时机 | 合并与防打扰规则 | 覆盖代码范围 |
| --- | --- | --- | --- |
| **全部自动新待办**（正式审批节点 + 非审批业务待办 + 员工入职审核） | 工作日（周一至周五）北京时间 **`09:30`、`14:30`**（周末静音） | 每条新待办至多提醒 1 次；到点前已办结/失效或已被手动催办的自动跳过；同窗口每人最多 **1 条** | 全部 20 个 `DutyNotificationPollingBase` 服务 + `RegisteredPaymentNotificationService` + `SpotProcurementReceiptReviewNotificationService` + `ContractSimpleTakeoverService`（去除直发改为统一入队）+ `EmployeeOnboardingService`（补齐提交/重提→综合部主管、转交→董事长入队） |
| **超期自动催办**（卡满 `24h / 72h / 144h`） | 并入工作日 **`09:30`**（周末静音） | 单条待办封顶 3 档；仅面向当前待办理人（排除被退回待修改发起人）；与当日 `09:30` 新待办合并为最多 **1 条** | `OverdueDutySmsService`（整合进统一汇总调度服务） |
| **人工手动「短信催办」** | **点击立刻发送**（7×24 小时含周末） | 保持同流程同职责 **1 分钟**冷却；成功后自动将该职责排除出下次定时汇总 | `ApprovalProgressService.remind`、`IndependentApprovalProgressService.remind` |
| **单据被退回 / 驳回修改** | **退回时立刻发送**（发给原发起人） | 保持现有全链路退回覆盖与去重幂等；不延迟至定时窗口 | 所有 `kind = "rejected"` / `stage = "correction"` / `duty = "correction"` 通知路径 |
| **账号安全验证码** | **立刻发送** | 原有 6 位 / 5 分钟 / 事务并发限流不变 | `SmsVerificationService`、`AccountSecurityService` |
| **安全异常下载告警** | **立刻发送** | DLP 异常大批量下载面向管理员的即时告警，不受业务待办降噪影响 | `DownloadAnomalyMonitorService` |

### 2.2 明确不做与安全边界

- **站内待办与红点**：始终实时查询数据库，不受短信汇总周期影响。
- **员工入职审核退回边界**：外部未批准入职申请人无系统 `User` 账号，继续保持原安全基线（不伪造用户 ID、不向外部未入职手机号发退回业务短信）。
- **无手动催办入口的执行类待办**：出纳待付款（普通付款执行、零采待实付、报销/借款放款）与已签结算待复核按工作日 `09:30 / 14:30` 定时汇总执行，本次**不额外新增**页面手动催办按钮。
- **提交表单交互红线**：发起/提交审批表单**不增加**「紧急立即发短信」勾选框（避免所有单据被习惯性勾选导致再次短信轰炸）；急件统一通过「短信催办」按钮触发。

---

## 三、工作日定时汇总、去重与超期合并规则

### 3.1 时间窗口与工作日口径

1. **时区与时段**：固定按北京时间（`Asia/Shanghai`，`UTC+8`）计算，默认窗口为 **`09:30`**（上午档 `morning`）与 **`14:30`**（下午档 `afternoon`）。
2. **工作日判定**：默认仅在**自然周一至周五**执行（`weekday ∈ [1..5]`），不接入外部法定节假日接口，避免节假日表失效与运维负担。
   - 周六、周日产生的新待办在入队后保持待汇总状态，若至周一 `09:30` 仍未处理且未被手动催办，统一并入**周一 `09:30`** 汇总短信；若周末已处理完毕，周一发 0 条。
3. **可配置环境变量**：
   - `APPROVAL_SMS_DIGEST_ENABLED`：定时汇总总开关，默认 `true`（前提仍需 `APPROVAL_SMS_ENABLED=true` 且通用模板有效；设 `false` 时不启用定时汇总调度）。
   - `APPROVAL_SMS_DIGEST_WINDOWS`：北京时间窗口配置，默认 `09:30,14:30`（格式 `HH:MM,HH:MM`，第 1 档对应上午档、第 2 档对应下午档）。
   - `APPROVAL_SMS_DIGEST_WEEKDAYS_ONLY`：是否仅工作日发送，默认 `true`。
   - `APPROVAL_SMS_DIGEST_GRACE_MINUTES`：窗口重启宽限期（分钟），默认 `60`（例如服务在 `09:30` 重启、`09:35` 恢复，在 `09:30~10:30` 内仍会补执行 `09:30` 档；超过宽限期则等待下一有效窗口，防止深更半夜补发）。
   - `APPROVAL_SMS_OVERDUE_ENABLED`（默认 `true`）与 `APPROVAL_SMS_OVERDUE_THRESHOLDS_HOURS`（默认 `24,72,144`）继续保留生效；原 `APPROVAL_SMS_OVERDUE_SEND_HOUR_MINUTE` 在合并模式下默认对齐上午档（`09:30`），不再独立另发第二条短信。

### 3.2 新待办发前复核与「已手动催办排除」规则

在每个有效窗口触发扫描时，对所有尚未消费的 `duty` 意图逐条执行发前核验：
1. **业务有效性复核**：调用原业务服务的 `lockDuty` + `currentMessage` 实时校验单据状态、当前活跃节点与接收人有效权限（含在职 `isActive`、有效手机号）。若已办结、已撤回/作废、节点已流转或权限失效，直接记终态 `cancelled`（`reason: "no_longer_pending"`），不计入汇总。
2. **手动催办排除（防重复双发）**：
   - 若某条待办自入队（`intent.createdAt`）起至本次窗口扫描期间，同一审批实例当前节点（`ApprovalActionLog` 中 `action = "remind"`、`metadata.kind = "sms_recipient_result"`、`metadata.userId = recipientId`、`metadata.status ∈ {"accepted", "unknown"}` 且对应 `sms_request` 命中同一 `currentNodeIndex`）或同一独立审核当前节点（`AuditLog` 中 `businessType = "independent_approval_reminder"`、`action = "recipient_result"` 命中同一 `recipientId` 与当前节点/`reminderToken`）**已被人工手动催办成功提交**，则将该待办意图记为终态 `cancelled`（`reason: "superseded_by_manual_remind"`），**排除出当次定时汇总**。
   - **重要边界**：仅排除**当前同一节点/职责**的当次新待办提醒，绝不影响后续流转到下一节点的新待办，也不影响该待办满 `24h / 72h / 144h` 后的超期阶梯提醒。
3. **仅提醒 1 次**：新待办意图在一次有效窗口中参与汇总并提交供应商（`accepted` 或 `unknown`）后，所有合并进该条短信的意图均写入终态回执，**后续窗口绝不再重复提醒**（除非停留满超期阈值进入 `09:30` 超期阶梯）。

### 3.3 超期合并与同窗口单人单条上限

1. **上午档（`09:30`）**：同时收集该接收人的两类资格事项：
   - 经 3.2 过滤后仍有效的新待办集合 $N$；
   - 已达到未消费超期档位（`24h / 72h / 144h`）的当前待办理事项集合 $O$（覆盖审批实例、31 类独立审核、已签结算待复核，排除被退回发起人）。
2. **下午档（`14:30`）**：仅收集经 3.2 过滤后仍有效的新待办集合 $N$（$O = \emptyset$）。
3. **单人单条聚合**：
   - 若 $N = \emptyset$ 且 $O = \emptyset$ → 不发短信（0 条）。
   - 否则对每个接收人**严格只调用 1 次 `SendSms`**。

### 3.4 幂等锁、故障与失败回退策略

- **窗口级幂等锁**：对 `(dateShanghai, slot, recipientId)` 加事务咨询锁 `pg_advisory_xact_lock(hashtextextended(lockKey, 0))`，以确定性 `AuditLog` ID 记录 `businessType = "duty_digest_sms_window"` 的 `dispatch_claimed` 与终态（`accepted` / `unknown` / `failed`），确保多实例与进程重启绝不重复发信。
- **`accepted` 或 `unknown` 语义**：
  - 视为已提交（`unknown` 严禁自动重发，遵循全站安全基线）；
  - 批量为本窗口合并的所有 `duty` 意图写入终态回执（`accepted` 或 `unknown`，携带 `digestId`），并按原有规则消费 $O$ 中所有已达档位（`overdue_duty_sms_tier_consumed`）。
- **明确 `failed` 语义**：
  - 超期档位**不消费**（下一工作日 `09:30` 重新评估）；
  - 窗口内合并的新待办意图不标 `accepted`，保持可由下一有效窗口重新评估（或留痕 `failed` 供排查，避免无限刷单）；单窗口内同一接收人不做死循环重试。
- **隐私与日志**：严禁在日志或 `AuditLog.metadata` 中记录手机号、腾讯云密钥或供应商原始错误正文。

---

## 四、纯文字无变量短信模板矩阵（既有 15 条 + 新增 15 条 = 30 条）

### 4.1 统一规范与计费护栏

- **零变量、零链接、零 `【】`**：所有 30 条模板 `TemplateParamSet` 恒为 `[]`，正文不包含网址与方括号（避免双签名拦截）。
- **单条计费长度**：签名 `【云南署舜建筑有限公司】` 固定占 12 字；以下 15 条新增正文长度均为 **31~36 字**，含签名总长 **43~48 字**（远低于 70 字单条计费上限）。
- **禁止复用旧参数模板**：模板解析继续拒绝等于 `APPROVAL_SMS_TEMPLATE_ID` 或 `APPROVAL_SMS_RICH_TEMPLATE_ID` 的值。

### 4.2 新增 15 条纯文字模板明细（可直接提交腾讯云审核）

#### A. 定时汇总专用（3 条）

| # | 场景标识 | 环境变量名 | 规范正文（可直接提审） | 含签名总字数 |
| --- | --- | --- | --- | --- |
| 1 | `morning_digest` | `APPROVAL_SMS_TEMPLATE_MORNING_DIGEST_ID` | `建工智管上午汇总：您有多项业务待处理，请登录建工智管集中查看。` | 43 字 |
| 2 | `afternoon_digest` | `APPROVAL_SMS_TEMPLATE_AFTERNOON_DIGEST_ID` | `建工智管下午汇总：您有多项业务待处理，请登录建工智管集中查看。` | 43 字 |
| 3 | `overdue_with_new` | `APPROVAL_SMS_TEMPLATE_OVERDUE_WITH_NEW_ID` | `建工智管重要提醒：您有超期待办及新待办事项，请尽快登录建工智管集中处理。` | 48 字 |

#### B. 岗位细分待办（3 条，与既有 6 大业务域并列）

| # | 类别标识 (`domain`) | 环境变量名 | 规范正文（可直接提审） | 含签名总字数 |
| --- | --- | --- | --- | --- |
| 4 | `payment_execution` | `APPROVAL_SMS_TEMPLATE_PAYMENT_EXECUTION_DUTY_ID` | `建工智管提醒：您有已批准的付款或放款待办理，请登录建工智管处理。` | 44 字 |
| 5 | `seal_archive` | `APPROVAL_SMS_TEMPLATE_SEAL_ARCHIVE_DUTY_ID` | `建工智管提醒：您有合同或结算用章、归档事项待处理，请登录建工智管办理。` | 47 字 |
| 6 | `employee_onboarding` | `APPROVAL_SMS_TEMPLATE_EMPLOYEE_ONBOARDING_DUTY_ID` | `建工智管提醒：您有新的员工入职申请待审核，请登录建工智管查看。` | 43 字 |

#### C. 人工「手动催办」专属（9 条，点击「短信催办」立刻发送）

| # | 类别标识 (`domain`) | 环境变量名 | 规范正文（可直接提审） | 含签名总字数 |
| --- | --- | --- | --- | --- |
| 7 | `contract` | `APPROVAL_SMS_TEMPLATE_CONTRACT_REMIND_ID` | `建工智管催办提醒：您有合同业务被催办，请尽快登录建工智管处理。` | 43 字 |
| 8 | `settlement` | `APPROVAL_SMS_TEMPLATE_SETTLEMENT_REMIND_ID` | `建工智管催办提醒：您有结算业务被催办，请尽快登录建工智管处理。` | 43 字 |
| 9 | `payment` | `APPROVAL_SMS_TEMPLATE_PAYMENT_REMIND_ID` | `建工智管催办提醒：您有付款业务被催办，请尽快登录建工智管处理。` | 43 字 |
| 10 | `procurement` | `APPROVAL_SMS_TEMPLATE_PROCUREMENT_REMIND_ID` | `建工智管催办提醒：您有采购业务被催办，请尽快登录建工智管处理。` | 43 字 |
| 11 | `expense` | `APPROVAL_SMS_TEMPLATE_EXPENSE_REMIND_ID` | `建工智管催办提醒：您有费用报销被催办，请尽快登录建工智管处理。` | 43 字 |
| 12 | `fund_ledger` | `APPROVAL_SMS_TEMPLATE_FUND_LEDGER_REMIND_ID` | `建工智管催办提醒：您有资金与台账业务被催办，请尽快登录建工智管处理。` | 46 字 |
| 13 | `seal_archive` | `APPROVAL_SMS_TEMPLATE_SEAL_ARCHIVE_REMIND_ID` | `建工智管催办提醒：您有用章或归档事项被催办，请尽快登录建工智管处理。` | 46 字 |
| 14 | `employee_onboarding` | `APPROVAL_SMS_TEMPLATE_EMPLOYEE_ONBOARDING_REMIND_ID` | `建工智管催办提醒：您有员工入职审核被催办，请尽快登录建工智管处理。` | 45 字 |
| 15 | `generic` | `APPROVAL_SMS_TEMPLATE_GENERIC_REMIND_ID` | `建工智管催办提醒：您有待办事项被催办，请尽快登录建工智管处理。` | 43 字 |

> 注：既有 15 条模板（6 大类待办 + 通用待办 + 6 大类退回 + 通用退回 + 超期模板）全部保留，环境变量名不变。

### 4.3 新增 3 个岗位细分待办的精确业务映射

| 新增类别 (`domain`) | 精确覆盖的业务类型与入口 | 说明 |
| --- | --- | --- |
| `payment_execution` | `registered_payment_execution`（普通付款待出纳实付）、`spot_payment_execution_duty_notification`（零采付款待出纳实付）、`expense_claim_funding_duty_notification`（费用报销/借款待出纳放款） | 仅覆盖审批通过后进入出纳实付/放款阶段的待办；付款审批、零采付款审批、报销审批仍归属 `payment` / `expense` |
| `seal_archive` | `contract_seal`（合同用章）、`contract_archive`（合同归档确认）、`settlement_archive` / `settlement_signed_archive_duty_notification`（结算归档确认），以及 `ContractDutyNotificationService` 中 `stage ∈ {"seal", "archive"}` | 合同审批、补充协议审批、履约确认、已签结算复核仍分别归属 `contract` / `settlement` |
| `employee_onboarding` | `employee_registration`（员工入职初审→综合部主管、转交董事长复核→董事长，以及对应的手动催办） | 从原 `generic` 独立拆出 |

### 4.4 精确路由优先级与平滑回退链

#### 1. 定时汇总窗口路由优先级（对每个接收人）

1. **`O.length > 0 && N.length > 0`**（仅 `09:30` 档可能出现）→ `overdue_with_new`
2. **`O.length > 0 && N.length === 0`**（仅 `09:30` 档）→ `overdue`
3. **`O.length === 0 && N.length > 0`**：提取 $N$ 中所有有效待办的去重 `domain` 集合 $D$：
   - 若 $|D| = 1$ 且唯一元素 $d \neq \text{"generic"}$ → 路由至 `duty(d)`（命中 6 大类或 3 个岗位细分对应的精准待办模板）；
   - 否则（$|D| \ge 2$ 跨多类，或仅含 `generic`）→ 上午档路由至 `morning_digest`，下午档路由至 `afternoon_digest`。

#### 2. 人工手动催办与退回路由

- **人工手动「短信催办」**：一律路由至 `remind(domain)`（其中用章/归档识别为 `seal_archive`，员工入职识别为 `employee_onboarding`，其余按 6 大类识别，兜底 `generic`）。
- **被退回 / 驳回修改**：继续沿用原 6 大类 + `generic` 的 `rejected(domain)` 路由（用章/归档与付款执行退回按原属 `contract` / `settlement` / `payment` / `expense` 映射）。

#### 3. 逐级平滑回退顺序（新模板未配置或审核前零中断）

- `morning_digest` / `afternoon_digest` → 对应汇总模板 → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`
- `overdue_with_new` → `OVERDUE_WITH_NEW` → `OVERDUE` → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`
- `overdue` → `OVERDUE` → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`
- `duty(payment_execution)` → `PAYMENT_EXECUTION_DUTY` → `PAYMENT_DUTY` → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`
- `duty(seal_archive)` → `SEAL_ARCHIVE_DUTY` → `CONTRACT_DUTY` → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`
- `duty(employee_onboarding)` → `EMPLOYEE_ONBOARDING_DUTY` → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`
- `duty(other 6 domains)` → `<DOMAIN>_DUTY` → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`
- `remind(domain)` → `<DOMAIN>_REMIND` → `GENERIC_REMIND` → `duty(domain)` 回退链 → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`
- `rejected(domain)` → `<DOMAIN>_REJECTED` → `GENERIC_REJECTED` → `APPROVAL_SMS_GENERIC_TEMPLATE_ID`

---

## 五、后端技术架构落点（零数据库迁移）

复用迁移 `#383` 已落地的 `DutyNotificationOutbox`、`AuditLog` 与 `ApprovalActionLog`（含既有 `AFTER INSERT` 触发器），**不新增数据库表、不新增字段、不新增 Prisma 迁移**：

1. **快慢双轨分流（`rejected` 即时 + `duty` 定时汇聚）**：
   - 现有 `DutyNotificationOutboxDispatcher` 及各业务服务 `afterCommit()` 仅对 **`kind === "rejected"`（驳回/退回修改）** 立即派发短信并写终态回执；
   - 对 **`kind === "duty"`（新待办）** 意图，在 `APPROVAL_SMS_DIGEST_ENABLED !== "false"` 时**禁止立即外发短信**：
     - 事务入队保持原样写入 `AuditLog` / `ApprovalActionLog`（`action = 'queued'`），保留完整审计可追溯性；
     - `DutyNotificationOutboxDispatcher` 遇到纯 `duty` 或混合 `noticeKind` 中的 `duty` 行时，将其 `DutyNotificationOutbox.nextAttemptAt` 顺延至下一个有效工作日汇总窗口（或交由统一 `DutyDigestSmsService` 在窗口内批量认领汇总），保证闲时零轮询扫描，绝不进入死循环重试。
2. **补齐 4 处非标准入口纳入统一汇总**：
   - `RegisteredPaymentNotificationService`（`ApprovalActionLog` 队列）：切入定时汇总轨道，路由为 `payment_execution / duty`；
   - `SpotProcurementReceiptReviewNotificationService`（`AuditLog` 队列）：注册进统一调度与定时汇总轨道，路由为 `procurement / duty`；
   - `ContractSimpleTakeoverService.notifyRecipientsBestEffort`：移除直调 `this.sms.send(...)`，改为在业务事务内经 `IndependentRejectionNotificationService.queueDuty`（`domain: "fund_ledger"`）入队参与定时汇总；
   - `EmployeeOnboardingService`：在 `register` / `resubmit`（目标有效 `comprehensive_director`）与 `review` 转交董事长（目标有效 `chairman`）时，在业务事务内经 `IndependentRejectionNotificationService.queueDuty`（`domain: "employee_onboarding"`）入队参与定时汇总。
3. **统一汇总与超期调度服务（`DutyDigestSmsService` / 演进 `OverdueDutySmsService`）**：
   - 在工作日 `09:30` 与 `14:30`（含重启宽限期）唤醒执行；
   - 汇总各注册服务提供者的待办候选（实时调用各自的 `lockDuty` + `currentMessage` + 手动催办排除检查），在 `09:30` 同步合并 `listActiveOverdueCandidates`；
   - 按 `recipientId` 聚合选模、加咨询锁并持久化 `duty_digest_sms_window` 声明与回执，逐一为合并意图落终态（触发既有触发器自动将 `DutyNotificationOutbox` 置为 `dispatched`）。
4. **待办短信状态读取接口兼容**：
   - `AuditDutyNoticeStatus`（及 `MultiDutySmsStatusPanel` 后端接口）对处于等待定时汇总状态的新待办意图明确标记（例如扩展 `deliveryMode: "digest" | "immediate"` 或 `status: "scheduled"` / `nextDigestAt` 字段，且 `canRetry = false`），避免前端误将等待汇总的记录展示成异常或暴露无效重试按钮；真实 `failed` 的实时退回短信继续保持 `canRetry = true`。
5. **运维文档同步**：
   - 更新 `docs/runbooks/approval-progress-sms.md`，补齐 15 条新模板环境变量、汇总窗口配置项与验证命令说明。

---

## 六、前端（Web Admin）交互与文案适配

1. **发起/提交成功提示文案更新**：
   - 将如 `apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts` 及全站其他提及“系统将向审批人发送短信提醒”的提交提示，统一改为清晰引导文案：
     > 例：`合同审批已发起，系统将在工作日 09:30 / 14:30 汇总短信提醒审批人；如紧急请点击【短信催办】`
   - 不在任何提交表单新增「紧急立即发短信」勾选框。
2. **详情页短信状态组件适配（`DutySmsStatusPanel.vue` / `MultiDutySmsStatusPanel.vue`）**：
   - 对处于等待定时汇总的新待办记录，文案清晰展示为「已加入工作日 09:30 / 14:30 定时汇总提醒（急件可点短信催办）」，而非误导性的「等待发送」；
   - `onlyOnError` 模式下，等待定时汇总视为正常状态保持静默，不弹出提示；
   - 实时退回短信若发送失败，仍正常显示失败与「重新发送」按钮。
3. **手动「短信催办」体验核对（`ApprovalProgressPanel.vue` / `RelatedApprovalList.vue`）**：
   - 确认弹窗与催办记录文案清晰说明「将立即向所选未办理人员发送催办短信」，保留 1 分钟冷却提示；
   - 不为出纳待付款、报销放款、已签结算复核额外新增催办按钮。

---

## 七、验证要求与安全边界

1. **外部隔离**：严禁连接生产库、严禁向腾讯云真实外发测试短信；所有自动化测试均采用内存/模拟 `ApprovalSmsService`。
2. **后端核心（Ticket `[1/2]`，T1）必测矩阵**：
   - **30 模板路由与回退单测**：覆盖全部 15 条新增模板 + 15 条既有模板路由、逐级回退顺序、拒绝旧带参模板 ID、所有正文纯文字无变量；
   - **工作日窗口与周末静音测试**：`09:29` 不发、`09:30` 发上午档、`14:30` 发下午档、周六/周日全天跳过、周末入队待办在周一 `09:30` 聚合发出、宽限期内重启补发与超宽限期不误发；
   - **聚合选模优先级测试**：单一大类命中精准待办模板、3 个岗位细分命中精准细分模板、跨多类命中 `morning_digest` / `afternoon_digest`、`09:30` 仅超期命中 `overdue`、`09:30` 超期+新待办命中 `overdue_with_new` 且严格只发 1 条；
   - **发前核验与手动催办排除测试**：到点前已审批/办结的发 0 条；到点前已被手动「短信催办」命中的同一节点新待办排除出当次汇总（不双发），流转到下一节点的新待办仍正常参与汇总；手动催办本身立刻发新 `remind` 模板并保持 1 分钟冷却；
   - **即时通道回归测试**：`rejected` / `correction` 退回通知仍立即外发、不受定时汇总阻挡；安全验证码与 `DownloadAnomalyMonitorService` 仍立即外发；
   - **真实隔离 PG16 验收（受限角色 `jiangkong_runtime`）**：真实事务入队→回滚无残留→并发窗口咨询锁幂等→`unknown` 不自动重发→`failed` 不消费超期档位→容器与匿名卷零残留清理；
   - 通过 `pnpm verify:verification-tier:local`（确认 T1）、API `typecheck`、`lint`、`check:business-errors` 与 `docs/runbooks/approval-progress-sms.md` 同步核对。
3. **前端适配（Ticket `[2/2]`，T2）必测矩阵**：
   - Vitest 覆盖 `DutySmsStatusPanel`、`MultiDutySmsStatusPanel`、`ApprovalProgressPanel` 与提交提示文案；
   - Web Admin `typecheck`、`lint`、`check:ui` 及必要桌面/手机 Playwright 冒烟；
   - 通过 `pnpm verify:verification-tier:local`（确认 T2）。
