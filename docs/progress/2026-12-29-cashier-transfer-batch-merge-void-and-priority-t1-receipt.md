# 出纳三项高频工作流升级（互转按项目合并批次、作废未付余额/整单作废、待付款优先级排序）（T1 主回执）

- **日期**：2026-12-29
- **分支**：`feat/cashier-transfer-batch-void-priority`（基线 `origin/main` = `c02e24866a459b2cf025c2db51adad4e06c481aa`）
- **实测代码候选 SHA**：`fd4df3a9fb49728ea7750d229aab2f961f02d6f1`（本回执提交紧随该候选 SHA，无代码改动）
- **自动计算分档**：`T1`（`pnpm verify:verification-tier:local` 触发数据库迁移、Schema 与资金/付款核心路径）
- **数据库迁移**：新增 **1 个迁移（#425）** `services/api/prisma/migrations/20261229010000_cashier_transfer_batch_merge_void_and_priority/migration.sql`（终端 SHA256：`2c8f074950cb4ce8e840b9302d0799d217642faf5b232266f884d4d0cfb60f0b`），已同步全部迁移基线清单（`425`，0 漂移）及最小权限角色授权（`jiangkong_runtime` / `jiangkong_backup_reader`）。
- **生产触碰**：**0 次**（仅本地功能分支与一次性隔离 PostgreSQL 16 容器验证，未推远端、未触碰 `jgzg-prod`、生产库或腾讯云 COS）

## 一、三项业务需求交付清单

### 1. 公司互转实付：同项目 / 同归属资金来源批次合并选择与合并落账
- **背景**：转出账户下同一项目或统筹池存在多笔历史来源批次时，出纳登记实付需逐笔拆填金额。
- **实现**：
  - 后端 `CompanyTransferRegisteredExecutionService` 新增 `availableSourceGroups`（按 `project` / `pending` / `company_daily` 汇总同归属可用余额）与 `projectAllocations` 参数；加锁事务内按原批次确定性 FIFO 扣减底层批次，并在转入账户将同归属合并为 1 条 `FundAccountSourceBatch`，同时在 `RegisteredCompanyTransferExecutionAllocation` 完整保留逐笔扣减与冲销溯源。
  - 迁移 #425 放开 `RegisteredCompanyTransferExecutionAllocation.receivedSourceBatchId` 唯一约束为普通索引，并同步升级数据库触发器 `jg_registered_company_transfer_execution_check()` 与 `jg_registered_company_transfer_reversal_check()`（严守同项目/同归属守恒，继续拦截 `storage` 跨项目混并）。
  - 前端 `CompanyTransferPage.vue` 默认展示「按项目合并选择」，同时保留「展开按原始明细批次选择」切换开关。

### 2. 实际支付小于申请金额作废剩余 + 已批未付（0 实付）整单作废（全站 7 类待付业务）
- **权限与安全规则（方案 A）**：
  - 公司账户支付单由出纳（`finance_staff`）或财务主管（`finance_director`）办理，公共现金单由公共现金保管人（`comprehensive_director`）或财务主管（`finance_director`）办理；会计、经办、项目经理及纯技术管理员禁止越权。
  - 所有作废操作均要求必填原因（2–500 字）+ 本人当前登录密码二次确认，写双审计日志（领域动作 + `payment.remaining_voided`），自动清理失效的待付款优先级记录、取消队列中待发短信（`DutyNotificationOutbox`），并向申请人与财务主管推送铃铛知会（不虚增待办红点）。
  - 费用/无合同付款作废项目未付金额时，自动追加负向 `OperatingFact(entryKind: "correction")` 冲减经营台账成本与应付；公司日常费用报表（`FinanceReportsService`）同步扣减 `voidedRemainingAmountCents`；已按实结清的记录禁止再冲销历史实付，确保账目闭环。
- **覆盖全站 7 类待付单据 + 双入口 UI**：
  - 覆盖：费用报销/无合同付款/员工备用金（`ExpenseClaim`）、合同付款（`PaymentRequest`）、零星材料付款（`SpotProcurementPayment`）、待补合同暂付款（`TemporaryContractAdvance`）、公司互转 V2（`CompanyTransfer`）、垫资本金归还（`RegisteredPrincipalReturnApplication`）、对外出借审批单（`OutboundLoan`）。
  - 前端公共组件 `JgVoidRemainingPaymentDialog.vue` 与 `JgVoidRemainingAfterPayField.vue`（严格遵循 TDesign + `--jg-*` 规范）：
    1. **登记实付同步结清**：实付金额小于剩余待付时，表单内直接勾选「按本次金额结清，同时作废剩余未付 ¥X.XX」一步完成；
    2. **独立作废按钮**：详情页/台账提供「作废待付单 / 作废剩余未付」独立按钮，直接处理 ¥0.02 尾差或 0 实付整单作废。

### 3. 待付款三档优先级标记与共享排序（优先付 / 正常 / 可暂缓）
- **实现**：
  - 迁移 #425 新增 `PaymentQueuePriority` 表（`urgent` / `normal` / `deferred` + 200 字内选填说明），授予 `jiangkong_runtime` 读写与 `jiangkong_backup_reader` 只读。
  - 新增 `PaymentQueuePriorityModule`（`PUT /payment-queue-priorities` + `GET /payment-queue-priorities/capability`），授权出纳（全局或项目级）、财务主管、公共现金保管人（限公共现金单）、董事长与总经理标记，记审计并主动失效首页只读缓存。
  - 首页「待我处理」（`HomePage.vue`）与「资金办理工作台」（`FundsWorkbenchPage.vue`）共用后端持久优先级，默认按「优先付最前 → 正常 → 可暂缓沉底」排序，并提供「全部优先级 / 只看优先付 / 隐藏可暂缓」快捷筛选；可点击标签通过 `JgPaymentPriorityControl.vue` 一键调整并写备注。

## 二、验证命令与实测结果（候选 SHA `fd4df3a9fb49728ea7750d229aab2f961f02d6f1`）

| 门禁类别 | 执行命令 | 实测结果 |
| --- | --- | --- |
| 变更分档 | `pnpm verify:verification-tier:local` | 自动判定 **T1**（数据库迁移 + 资金核心链路） |
| 迁移基线与编排单测 | `pnpm check:migration-baseline && pnpm test:ci-orchestration` | 基线 **425** 零漂移，**267/267** 编排用例通过 |
| 后端静态质量 | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --dir services/api run typecheck && lint && check:business-errors && build` | **0 错 0 告警**，1,101 文件业务错误规范通过，生产构建通过 |
| 后端 11 域全量单测 | `services/api` 下 `payment / expense-claim / spot-procurement / temporary-contract-advance / company-transfer / fund-account / outbound-loan / finance-reports / funds-workbench / me / payment-queue-priority` 非 `.pg.` 单测 | **191/191 套件通过，2,504 用例通过**（1 项历史跳过，含新增 `payment-remaining-void.spec.ts` 10/10 与 `payment-queue-priority.service.spec.ts` 5/5） |
| 前端静态质量与构建 | `pnpm --dir apps/web-admin run typecheck && typecheck:e2e && lint && check:ui && build` | **0 错 0 告警**，318 文件 UI 治理 0 违规 0 棘轮超限，Vite 生产包构建成功（29.79s） |
| 前端 9 域全量单测 | `pnpm --dir apps/web-admin exec vitest run src/api/ src/pages/{home,funds,fund-movements,loan-ledger,temporary-contract-advances,spot-procurement,payments,expense-claims}/` | **175/175 文件通过，1,324/1,324 用例通过** |
| 架构边界与中文语言 | `pnpm check:architecture-boundaries && node scripts/check-business-language.mjs` | **1,668 文件 0 新增违规**，中文业务语言检查通过 |
| 全站发布清单 | `pnpm inspect:release-manifests --skip-build` | **900 路由、783 包装、610 页面动作、POL-21 15/15、0 阻塞、0 漂移** |
| 浏览器 P0 冒烟门 | `CI=true pnpm --filter @jiangkong/web-admin test:e2e:p0` | **20 passed, 2 skipped, 0 failed（28.0s）** |
| 真实隔离 PG16 #1（最小权限角色） | `node services/api/prisma/run-runtime-role-grants-local.cjs` | **PASSED（8.8s，`runtimeSuperuser: false`，89 函数 0 漏授，34 活调全过，`cleanupVerified: true`）** |
| 真实隔离 PG16 #2（审批中心与首页 HTTP） | `node services/api/prisma/run-issue420-approval-center-local.cjs` | **PASSED（3/3，82.7s，实时验证 PG16 + HTTP + PDF）** |
| 真实隔离 PG16 #3（迁移 #425 触发器/约束/ACL） | 一次性 `postgres:16` 容器下两遍幂等执行迁移 #425 原文，并以非超管 `jiangkong_runtime` 与 `jiangkong_backup_reader` 实测全部 9 项约束/触发器（含 `PaymentQueuePriority` 读写/拒写、`ExpenseClaim` 尾差结清、`PaymentRequest` 两步触发器、`CompanyTransfer` V2 同项目合并落账/跨项目拒并/冲销/作废、`OutboundLoan` 与 `TemporaryContractAdvance` 约束） | **PASSED（9/9 项全过，6.08s，`runtimeSuperuser: false`，`cleanupVerified: true`）** |
| Docker 清理核验 | `docker ps -a` | 本轮新建全部一次性容器及匿名卷 **0 残留** |

## 三、未覆盖边界与下一步

1. **尚未推送 / 建 PR / 上线**：所有改动均在本地功能分支 `feat/cashier-transfer-batch-void-priority`，待业务所有者确认后推送远端并创建带 `验证分档: T1` 声明的 PR。
2. **合并后门禁**：PR 合入 `main` 后，将按 `AGENTS.md` 持续盯绿 `main` 全量 CI（含远端完整 425 迁移重放、PostgreSQL 16 核心门禁与 4 分片全量后端单测）。
3. **生产上线**：涉及 `jgzg-prod` 数据库执行迁移 #425 与前后端发布时，须先完成上线前全库备份并获业务所有者单独确认后再实施。
