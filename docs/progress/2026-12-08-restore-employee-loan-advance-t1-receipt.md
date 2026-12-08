# 2026-12-08 恢复员工暂支备用金 / 借款全链路（T1 验证回执）

- **分支与候选提交**：`feat/restore-employee-loan-advance`（基于 `0e751da05`；本地提交：DB 迁移 `914ed4f62`、后端实现 `34358e70e`、前端界面 `86c9b81f6`，及本清单与回执提交）。
- **验证分档**：`T1`（新增数据库迁移 `#366` `20261208173000_restore_employee_loan_advance`、资金账户双向联动、审批与权限变更、审计留痕）。
- **核心变更范围**：
  1. **数据库迁移 #366 与权限基线**（`914ed4f62`）：
     - 允许 `claimType = 'loan'` 免填「使用单位」（`ExpenseClaim.companyEntityId` 与 `companyEntityNameSnapshot` 改为可空，由 `ExpenseClaim_company_entity_required_check` 保证 `reimbursement` / `incidental_expense` 仍强制必填）；
     - 为 `ExpenseClaim` 增加放款渠道 `loanFundingChannel`（`public_cash` / `company`）及财务主管/综合部主管留痕改渠道审计字段与 `ExpenseClaim_loan_funding_channel_check`；
     - `EmployeeProjectLoanAccount` 放宽 `companyEntityId` 可空并允许无项目通用归属 `scopeKey = 'general'`（向后兼容历史 `company:*` 账户）；
     - `EmployeeProjectLoanEntry` 与 `EmployeeLoanRepayment` 关联实际放款/收款/冲销资金账户（`fundAccountId`）及余额版本快照（`fundRegistrationId` / `reversalFundRegistrationId`）；
     - 扩展 `FundAccountBalanceRegistration_transfer_kind_check` 允许 `employee_loan_disbursement`、`employee_loan_repayment`、`employee_loan_repayment_reversal` 三种追加式已确认资金变动，不修改既有付款/退款/互转触发器；同步更新 366 迁移基线清单及共享权限 `expense_claim.disburse`、`expense_claim.loan_channel.adjust`、`expense_claim.public_cash_disburse`、`expense_claim.repayment.record`、`expense_claim.repayment.reverse`。
  2. **后端并联审批、双渠道放款与资金联动**（`34358e70e`）：
     - 任何人（含代办）可发起暂支申请，项目与使用单位均按业务规则解耦；项目暂支走 4 节点并联审批（`综合部主管 + 项目经理 + 财务主管 + 董事长/总经理 OR 签`），无项目暂支走 3 节点并联审批（免项目经理、不恢复旧事实证明人），复用撤回、退回修改重提、自审口令确认、统一驳回横幅/待办与签字审批单归档；
     - 审批通过后待放款余额 > 0 期间，财务主管或综合部主管可留痕切换「现金 ↔ 公司」放款渠道并刷新待办与通知；
     - 新增 `employee-loan-funding.ts`：现金放款仅当前具名公共现金保管人（综合部主管）扣减「公共现金」，公司放款由财务/出纳（`finance_staff`）扣减已核对公司资金账户，严守来源批次隔离（无项目暂支禁止挪用任何项目专款，项目暂支仅允许用本项目专款或日常/待定池），且保留原 `asOfDate`；
     - 一步收款登记退还余款（保持旧两步确认接口下线），允许跨渠道退还（退现金由综合部主管收款，退公司账户由财务/出纳或财务主管收款）并原子加回目标资金账户；财务主管纠错冲销同步回退个人暂支余额与资金账户且绝不扣减无关项目专款；
     - 同范围报销自动冲账（项目报销冲同项目暂支，无项目报销冲 `general` / 历史无项目暂支），修复 `reserveLoanOffsets` 未扣除已预留额度的历史超额预留缺陷；全额放款自动生成 A5 放款归档单 PDF。
  3. **前端 Web 管理端界面与全站清单**（`86c9b81f6` + 清单提交）：
     - `ExpenseClaimCreatePage.vue` 恢复「暂支备用金」申请类型，选择暂支时隐藏「使用单位」、必填「放款方式（现金/公司）」、项目可选；
     - `ExpenseClaimDetailPage.vue` 接入新建跨组件 `ExpenseClaimLoanFundsPanel.vue`（TDesign + `--jg-*` token）：展示放款渠道与改渠留痕、财务主管/综合部主管改渠弹窗、分批放款（含资金账户与来源批次选择 + 凭证上传 + 密码确认）、一步跨渠道退还余款、财务主管冲销退还与放款 PDF 补生成；
     - `ExpenseClaimWorkbenchPage.vue` 恢复类型筛选与金额/状态展示；`FundAccountsPage.vue` 正确展示 3 种暂支资金变动流水标签。
- **本地验证命令与结果**：
  - `pnpm run check:migration-baseline`：通过（366 条迁移，`terminalMigration = 20261208173000_restore_employee_loan_advance`，SHA-256 `0da582223f1350f191fa9ed8b7018637cc1327ed043221909444320f011a73b6`，`drift: []`）。
  - `pnpm --dir packages/shared-domain test`：38/38 套件、301/301 用例通过。
  - `pnpm run test:ci-orchestration`：266/266 用例通过（0 失败）。
  - `pnpm --dir services/api run typecheck && lint && check:business-errors && build`：全部通过（扫描 1,126 个生产 TS 文件，0 违规）。
  - 后端针对性单元测试（17 个核心套件）：
    - `employee-loan-funding`、`expense-claim.service`、`expense-claim.controller`、`expense-claim-funding-notification.service`、`me.service`、`approval-form.service`、`approval-progress.service`：7/7 套件，295 passed（9 条需环境开关的既有跳过用例），0 failed；
    - `funds-workbench.service`、`fund-flow.service`、`permission.guard`、`rejected-approval-work-items`、`expense-claim-parallel-approval`、`expense-claim-operating-source.adapter`：6/6 套件，124/124 passed；
    - `expense-claim-progress-privacy`、`expense-claim-approval-form-renderer`、`expense-claim-final-payment-pdf`、`expense-claim-approval-cutover`：4/4 套件，14/14 passed。
  - `pnpm --dir apps/web-admin test`：230/230 套件、1,921/1,921 用例全部通过（含新增 `ExpenseClaimLoanFundsPanel.test.ts`）。
  - `pnpm --dir apps/web-admin run typecheck && lint && check:ui && build` + `pnpm run check:business-language`：全部通过（0 错误，`vite build` 13.64s 完成）。
  - 全站 6 份清单严格校验（`--check --require-ready`）：
    - `WHOLE_SITE_ROUTE_MANIFEST_OK: 815 routes`
    - `WHOLE_SITE_WEB_API_MANIFEST_READY: 713 wrappers, 795 bindings`
    - `WHOLE_SITE_PAGE_ACTION_MANIFEST_READY: 401 actions, 0 blockers`
    - `WHOLE_SITE_ROUTE_USAGE_MANIFEST_READY: 815 routes, 0 unclassified`
    - `WHOLE_SITE_CAPABILITY_MATRIX_READY: 815 routes, 0 blockers`
    - `用户可填写入口清单：ready，当前业务动作 392，技术动作 6，旧写入口 410 0，只读旧入口 13，阻塞 0`
  - **一次性隔离 PostgreSQL 16 真库 T1 验证**（本地 `postgres:16` 镜像 `sha256:ce8115080264...`，`--pull=never`，`127.0.0.1` 仅本机回环，运行号 `d824742c-d816-49d0-8791-a0821755897f`）：
    - Phase 1（升级兼容性与零漂移）：由 `main` 基线（#365）建表并装配生产级资金账户/费用/暂支 CHECK 约束与触发器，直接执行 `migration.sql`（#366）成功，通过 `prisma migrate diff` 验证表/列/可空/索引零漂移（仅 6 条刻意设置的数据库级 `ON DELETE RESTRICT` 外键）；
    - Phase 2（真实 NestJS HTTP + 真实 PG16 + 生产资金守恒/不可变/血缘触发器 + SHA-256 核验文件绑定目录，`src/expense-claim/employee-loan-restore.http.pg.spec.ts`）：2/2 用例全过（覆盖非暂支无使用单位 `23514` 拦截、无项目 3 节点审批、留痕双次改渠、无项目挪用项目专款 `409` 拒绝、公司日常池放款及 PDF 归档、项目暂支驳回修改重提与 4 节点审批、综合部主管现金放款、跨渠道一步退还、部分退还后项目报销按真实剩余余额冲账、无项目报销自动冲账、现金退还及财务主管冲销原子双退、重复冲销拦截）；
    - Phase 3（真实 PG16 事务外发箱与待办隔离，`src/expense-claim/expense-claim-funding-notification.pg.diagnostic.spec.ts`）：1/1 用例通过；
    - 清理核验：`docker rm --force --volumes` 已删除容器 `315db1df5e72...` 及匿名卷 `bf7255cd8cc8...`，`docker inspect` / `docker volume inspect` 与 `docker ps -a --filter label=jg.loan-t1-run` 均确认零残留。
- **未覆盖边界与上线前说明**：
  - 本次验证仅在本地功能分支与一次性隔离容器完成，**尚未推送远程、尚未建 PR、尚未对 `jgzg-prod` 生产服务器或生产库做任何写入/迁移**；
  - 建 PR 前需合并最新 `origin/main`（`46759419e`，0 新增迁移，仅 2 处前端/工作台小改动需合并复验），PR 正文须标注 `验证分档: T1`，由 GitHub Actions CI 补齐后端全分片、3 组 PG16 核心动态门禁及 Playwright P0 浏览器冒烟验证。
