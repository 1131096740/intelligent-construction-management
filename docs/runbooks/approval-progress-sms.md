# 统一审批进度与短信催办

## 本地实现边界

2026-10-27 用户授权本地实现、验证、提交、推送与创建 PR；暂不合并和部署。此文不构成生产启用或真实短信发送授权。

十二类审批实例统一接入：合同、结算、付款、费用与报销（含借款）、项目支出、零采申请、零采付款、项目垫资额度、结算例外额度、综合采购、公司间划转、资金执行事项。审批中心的“我参与的流程”提供统一入口；七类单据详情复用同一进度组件，两类额度流程可在审批中心查看。

另纳入 31 类独立审核：用章、合同/结算归档、收货复核、税务事实两阶段复核、历史接管复核/批次验收/合同侧及财务侧确认/更正、异常终止、员工还款、无票及票据异常确认、七类项目经营事实确认、四类模板发布，以及员工入职、履约范围复核、银行流水核验、代付及往来确认、对上合同金额修订、对上到账核销。独立审核在审批中心统一查看和催办；读取原业务状态，不创建第二套审批执行流程。具体来源和权限映射见本地验收记录。

- 发起人、该流程全部审批节点人员、明确转审/委托人员及已实际处理人员可以查看整条流程，包括尚未轮到和已经结束的流程。无关人员不可访问，技术管理员身份本身不提供业务审批权限；结算模板发布保留其原有技术管理权限，不扩展到业务审核。
- 已冻结人员名单的流程使用冻结名单；旧流程只有岗位而没有人员名单时，明确标注当前岗位人员，实际历史处理人以处理记录为准，不伪造历史名单。
- 入职申请在批准前没有系统用户身份，不能伪造申请人 ID；只有原有公司级审核人员及实际处理人员可从本入口查看。已生成的独立审核正式凭证映射回其原业务，避免生成重复待办。
- 查看权限不等于执行审批权限。审批执行仍使用原领域校验；催办接收人由服务端重新计算，仅限当前有效待审批人，会签已完成角色不再催办。委托沿用原业务允许的范围，资金执行事项的限定委托必须匹配同一事项；不支持转审的流程不因进度展示新增转审资格。受活跃项目限制的审核在项目停用后关闭催办，保留明确参与人员的历史回看。
- 费用与报销列表及详情补充流程参与人可见性，草稿不因参与历史流程而开放。仅凭历史审批资格查看借款单时，不返回员工整个借款账户或其他还款，只显示该单据自身的放款记录。头部显示真实当前环节，不再显示“按冻结审批节点办理”。

## 短信行为

点击“短信催办”后确认接收人。请求携带当前进度确认令牌；节点、状态或接收人变化时拒绝旧确认，要求刷新重确认，不能静默换人发送。服务端先持久化请求，再发送短信，逐人留存结果。相同请求标识重复提交不会再次发送；同一流程的同一当前职责在 60 秒内只接受一次手动催办，各参与人共享冷却时间。实际发送前再次检查当前节点和待审批人，变化时取消该接收人的发送。

短信结果分别显示“已提交发送”“失败”“结果待确认”，已提交不等于手机已送达。网络超时或进程中断后不自动重发；保留请求及已有接收人结果。60 秒后的新催办是用户主动发起的新请求，可能再次通知同一待审批人。手机号无效时记录失败，不展示完整手机号或供应商原始错误。未启用零采业务的项目保留进度查看，但不能催办零采审核。

## 供应商与配置

实现使用腾讯云 [SendSms 2021-01-11](https://cloud.tencent.com/document/product/382/55981)，固定供应商地址、TC3 签名、五秒超时，不跟随重定向、不自动重试。默认关闭；未启用时页面显示“短信服务尚未启用”，不会虚报已发送。

后续实际启用时，通过既有安全配置渠道注入以下环境变量，不把密钥写进仓库、日志或聊天：

| 变量 | 用途 |
| --- | --- |
| `APPROVAL_SMS_ENABLED` | 必须显式为 `true` |
| `APPROVAL_SMS_SECRET_ID` / `APPROVAL_SMS_SECRET_KEY` | 供应商调用身份 |
| `APPROVAL_SMS_APP_ID` | 短信应用 ID |
| `APPROVAL_SMS_SIGN_NAME` | 已审核的短信签名 |
| `APPROVAL_SMS_GENERIC_TEMPLATE_ID` | 已审核的国内纯文字通用待办模板，无链接、无参数（同时作为兜底模板） |
| `APPROVAL_SMS_TEMPLATE_*_DUTY_ID` | 可选：6 大业务域（`CONTRACT` / `SETTLEMENT` / `PAYMENT` / `PROCUREMENT` / `EXPENSE` / `FUND_LEDGER`）+ 3 个岗位细分（`PAYMENT_EXECUTION` / `SEAL_ARCHIVE` / `EMPLOYEE_ONBOARDING`）纯文字待办模板；未配置时按级回退 |
| `APPROVAL_SMS_TEMPLATE_*_REJECTED_ID` | 可选：6 大业务域 + `GENERIC` 纯文字退回通知模板；被退回/驳回修改保持**立刻发送**，未配置时逐级回退至通用退回模板或 `APPROVAL_SMS_GENERIC_TEMPLATE_ID` |
| `APPROVAL_SMS_TEMPLATE_*_REMIND_ID` | 可选：9 条人工手动「短信催办」专属纯文字模板（`CONTRACT` / `SETTLEMENT` / `PAYMENT` / `PROCUREMENT` / `EXPENSE` / `FUND_LEDGER` / `SEAL_ARCHIVE` / `EMPLOYEE_ONBOARDING` / `GENERIC`），点击催办**立刻发送**；未配置时逐级回退至 `GENERIC_REMIND` → 对应 `duty` 模板 → `APPROVAL_SMS_GENERIC_TEMPLATE_ID` |
| `APPROVAL_SMS_TEMPLATE_MORNING_DIGEST_ID` | 可选：工作日 `09:30` 上午多项待办合并汇总纯文字模板；未配置时回退至 `APPROVAL_SMS_GENERIC_TEMPLATE_ID` |
| `APPROVAL_SMS_TEMPLATE_AFTERNOON_DIGEST_ID` | 可选：工作日 `14:30` 下午多项待办合并汇总纯文字模板；未配置时回退至 `APPROVAL_SMS_GENERIC_TEMPLATE_ID` |
| `APPROVAL_SMS_TEMPLATE_OVERDUE_WITH_NEW_ID` | 可选：工作日 `09:30` 既有超期又有新待办合并纯文字模板；未配置时回退至 `APPROVAL_SMS_TEMPLATE_OVERDUE_ID` → `APPROVAL_SMS_GENERIC_TEMPLATE_ID` |
| `APPROVAL_SMS_TEMPLATE_OVERDUE_ID` | 可选：超期待办纯文字汇总催办模板；未配置时回退至 `APPROVAL_SMS_GENERIC_TEMPLATE_ID` |
| `APPROVAL_SMS_DIGEST_ENABLED` | 自动新待办定时合并汇总总开关，默认 `true`（仅在 `APPROVAL_SMS_ENABLED=true` 时生效；设 `false` 时回退逐笔实时与独立超期扫描） |
| `APPROVAL_SMS_DIGEST_WINDOWS` | 工作日北京时间汇总窗口，默认 `09:30,14:30`（第 1 档上午档与超期合流，第 2 档下午档） |
| `APPROVAL_SMS_DIGEST_WEEKDAYS_ONLY` | 是否仅自然周一至周五发送汇总与超期短信，默认 `true`（周六、周日静音，周末新待办顺延至周一 `09:30` 合并） |
| `APPROVAL_SMS_DIGEST_GRACE_MINUTES` | 汇总窗口重启宽限期（分钟），默认 `60`（窗口内重启仍补发，超宽限期不深夜误补发） |
| `APPROVAL_SMS_OVERDUE_ENABLED` | 超期自动催办开关，默认 `true`（仅在 `APPROVAL_SMS_ENABLED=true` 时生效；默认合并模式下并入工作日 `09:30` 同一聚合出口，同窗口每人最多 1 条） |
| `APPROVAL_SMS_OVERDUE_SEND_HOUR_MINUTE` | 仅当 `APPROVAL_SMS_DIGEST_ENABLED=false` 回退独立模式时的超期催办北京时间窗口，默认 `09:30` |
| `APPROVAL_SMS_OVERDUE_THRESHOLDS_HOURS` | 超期催办阶梯小时数，默认 `24,72,144`（封顶 3 次；仅催当前待办人，不催被退回发起人） |
| `APPROVAL_SMS_REGION` | 供应商支持的地域 |
| `APPROVAL_SMS_SESSION_TOKEN` | 使用临时凭证时的可选令牌 |

2026-11-19 用户确认采用已生效的纯文字通用模板；2026-12-07（#494）在不引入变量和链接的前提下扩展为按业务大类与退回/超期拆分的 15 条纯文字模板；2026-12-10（#714 / #715）升级为 **30 条纯文字无变量模板矩阵**（新增 3 条汇总 + 3 条岗位细分 + 9 条人工手动催办）并落地快慢双轨分流：自动新待办与超期统一于工作日北京时间 `09:30 / 14:30` 按人合并（每窗口每人严格最多 1 条、周末静音、发前复核并排除已手动催办职责），被退回修改、手动催办、安全验证码与异常下载告警保持立刻发送。详见 [2026-12-10 短信升级规格](../specs/2026-12-10-sms-twice-daily-digest-and-expanded-templates.md) 与 [2026-12-07 短信规格](../specs/2026-12-07-sms-domain-templates-rejection-coverage-overdue-reminder.md)。正文始终无链接、无参数，用户登录后在站内按权限查看待办及退回原因。

通用模板缺失或复用旧三参、五参模板标识时停止发送。现有业务内部意图和旧参数调用继续服务原待办流程，供应商边界只接受通用模板。账号验证码由独立服务发送。业务复验使用模拟供应商。真实非生产验收仅引用已授权的单条测试记录，无需为补回执重发。单独记录供应商受理与手机送达。只有接收端确认才能记为已送达。缺失的结果按实际记录为未核实。

## 本地复验

- API 定向测试：审批目录、费用服务、合同/结算/付款控制器、写冻结守卫。
- `pnpm verify:approval-progress:local`：先构建 API，再创建只绑定本机回环地址的一次性 PostgreSQL 16，应用当前迁移并运行真实 Nest HTTP/Prisma 验证。短信供应商替换为测试适配器。结束后删除本次创建的容器及匿名卷，不连接生产。
- `pnpm --filter @jiangkong/web-admin test`：Web 全量单测。
- Web 构建后运行 `pnpm --filter @jiangkong/web-admin exec playwright test --config playwright.approval-progress.config.ts`：桌面 Chromium 与手机 WebKit，所有业务接口由虚构测试数据模拟；覆盖成功、失败、结果待确认、确认接收人、刷新留痕和防重复点击。
- API/Web 类型检查和 lint，Web `typecheck:e2e`、`check:ui`。

新增接口为 `GET /approval-progress`、`GET /approval-progress/:instanceId`、`POST /approval-progress/:instanceId/remind`。审批实例沿用 ApprovalInstance/ApprovalActionLog；独立审核读取原业务表，以 AuditLog 留存催办预留及逐人结果。锁定业务记录并在发送前复核；不新增 Schema 或迁移。Web 统一使用新入口；合同、结算、付款三条旧催办 HTTP 入口按主线退役机制返回 410，避免遗留入口绕过统一流程。
