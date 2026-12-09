# 会计/出纳职责拆分、全站精准短信催办收口与资金账户直接复核入口（T1 验收回执）

- **日期**：2026-12-09
- **变更分档**：`T1`（新增数据库迁移 `#372`、调整资金与账务岗位权限矩阵、收口全站短信待办与逾期催办接收人、增强资金账户复核入口）
- **分支 / 候选 SHA**：`feat/finance-split-targeted-sms`（基于 `origin/main` `082c3b9f8`，代码提交 `5083beaea` → `fd63144c4` → `fe3b353f9` → `8908b3b29` → `8d708c4c5`；数据库迁移基线 `371 -> 372`）

## 1. 交付范围与对齐口径

### 1.1 钱账分离：正式拆分「出纳」与「会计」
- **出纳（`finance_staff`，岗位中文名规范为「出纳」，生产对应梁昆艳）**：
  - 专责公司资金与实付执行：资金账户期初/余额核对更正/转款确认、项目收款与垫资到账登记、员工借款放款与退回登记、公司互转出款与收款、各类实付执行与付款凭证上传（合同付款、费用报销、零星采购公司户付款、待补合同暂付款实付/退回、本金归还、退款与实付更正）。
  - 剔除账务、清账、发票、工资核算、经营归属、历史合同/历史经营/历史费用核实入账等写权限。
- **会计（`finance_accountant`，新增正式岗位「会计」，生产上线确认后切换曾颖）**：
  - 专责账务核对与核算：付款/项目费用财务记账（`payment.finance_record`、`project_expense.finance_record`）、零星采购发票维护/补票与异常终止发起、清账（`clearing.*`）、工资应付核销（`payable_settlement.*`）、历史工资承担与敏感导出、必要费用储备、项目资金争议、经营成本归属申请、项目融资额度申请、项目经营配置、历史合同接管财务侧、历史经营接管、历史费用核实入账、业主结算、上游资金事实与施工企业付款/扣费/代付、暂付款转费用，以及全部财务只读台账/导出/档案/进销存查看与本人费用报销发起。
  - 严格隔离出纳资金口与所有审批权（不能操作资金账户、实付、借款、收款、公司互转出款/收款）。
- **财务主管（`finance_director`）**：保留全部财务审批/复核权（含**合同履约确认第 2 节点**专属归口）及出纳应急兜底界面操作权，但**不再接收任何出纳或会计日常经办短信与逾期催办**。

### 1.2 全站精准短信催办收口（需要谁处理就发给谁）
- **已批待付实付通知（`RegisteredPaymentNotificationService`）**：仅推送和发送给 **出纳（`finance_staff`）**；财务主管与综合部主管不再收到该类待办短信。
- **零星材料实付通知（`SpotPaymentExecutionNotificationService`）**：按拟付款账户分流——公共现金仅发给当前公共现金保管人（**综合部主管**），公司户仅发给 **出纳（`finance_staff`）**。
- **资金账户转款通知（`FundAccountTransferNotificationService`）**：公司户收款仅发给 **出纳**；公共现金收款仅发给当前保管人；退回仅发给原登记人。
- **垫资本金归还通知（`FundPrincipalReturnNotificationService`）**：按原资金来源账户类型分流——公共现金来源仅发给当前保管人，公司户来源仅发给 **出纳**。
- **公司互转出款/收款通知（`CompanyTransferNotificationService`）**：仅发给 **出纳（`finance_staff`）**。
- **合同履约确认（`ContractWorkCompletionApprovalService` / `NotificationService`）**：第 2 节点专属归口 **财务主管（`finance_director`）**，兼容历史已冻结轮次。
- **独立审批与 09:30 逾期催办（`independent-approval-progress.sources.ts`）**：
  - 上游资金/施工企业付款（非口头依据）归口 **会计（`finance_accountant`）**，口头依据仍归口 **财务主管**；
  - 员工入职审核（`employee_registration`）：初审阶段（`pending`）仅通知/催办 **综合部主管**（董事长保留页面直接审批权），转交董事长（`chairman_review`）后仅通知/催办 **董事长**；
  - 董事长/总经理或签节点保持双方均收短信；同项目同一执行岗位多人且未事前指定单人时允许发给该岗位全部责任人，不发给部门其他岗位。
- **手动「短信催办」弹窗（`ApprovalProgressPanel.vue`）**：单人待办默认选中；多人待办默认**全部不勾选**，展示 `姓名（待处理职责）` 复选框，须由发起人明确勾选后仅发送给所选对象。

### 1.3 「资金账户」页面待复核直达入口优化
- **根因**：此前打开「资金账户」默认停在「公共现金」页签，账户卡片仅展示无按钮的灰/黄字提示，将「待财务主管复核」字样与「复核余额更正」按钮隐藏在第 7 个页签「流水与核对记录」内。
- **改进（`FundAccountsPage.vue`）**：
  - 页面顶部新增「待财务主管复核提醒」横幅（无论当前在哪个页签均立即可见），直接展示 `待财务主管复核` 标签、账户名、拟更正金额、核对日期、登记人及一键 **「处理复核」** 主按钮（点击即开复核弹窗）；
  - 各账户卡片同步显示 `待财务主管复核` 标签、原 E2E 提示语及直达 **「处理复核」** 按钮（无复核权仅显示「查看核对记录」）；
  - 「流水与核对记录」页签展示待复核数量标签，同时保留原有精确选择器文本与页签内「复核余额更正」按钮。

### 1.4 数据库迁移 `#372`（`20261209150000_finance_accountant_role_and_cashier_label`）
- 幂等写入 `Position` 记录 `('finance_accountant', '会计')`，并将 `finance_staff` 名称更新为 `'出纳'`；
- 将约束 `ProjectFinancingQuota_request_snapshot_check` 放宽为允许 `'finance_staff' | 'finance_accountant' | 'finance_director'`，保留既有数据兼容；
- 不在迁移脚本内静默改写 `UserPosition`，生产账号岗位调整留待上线后按确认清单执行。

## 2. 本地验证结果（绑定代码候选 SHA `8d708c4c5d940760f36cef63c23db53c6c6d2f06`）

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 共享领域单测 | `pnpm --filter @jiangkong/shared-domain test` | **38/38 套件，302/302 用例通过** |
| 全量后端 Jest 运行时测试 | `NODE_OPTIONS=--max-old-space-size=4096 pnpm --filter @jiangkong/api exec jest --config jest.runtime.config.cjs --maxWorkers=3` | **769/769 活动套件，10,876/10,876 活动用例通过（0 失败，120 个 PG/可选门禁套件按设计 skipped）** |
| 全量前端 Vitest（含手动催办与资金账户新增回归） | `pnpm --filter @jiangkong/web-admin test -- --run` | **242/242 套件，1,959/1,959 用例通过** |
| 全仓 Typecheck（含 E2E）与 Lint | `pnpm typecheck && pnpm --filter @jiangkong/web-admin exec tsc --project tsconfig.e2e.json --noEmit && pnpm lint` | **0 错误通过** |
| 前端 UI 与业务语言规则 | `pnpm --filter @jiangkong/web-admin check:ui && node scripts/check-business-language.mjs && node services/api/scripts/check-business-errors.self-test.cjs && pnpm --filter @jiangkong/api check:business-errors` | **0 错误通过** |
| 前后端生产编译构建 | `pnpm --filter @jiangkong/api build && pnpm --filter @jiangkong/web-admin build` | **0 错误通过** |
| 迁移基线与 CI 编排契约 | `pnpm check:migration-baseline && pnpm test:ci-orchestration` | **372 基线 clean（0 drift），266/266 通过** |
| 全站发布清单与能力矩阵 | `pnpm inspect:release-manifests --skip-build` | **838 路由、736 封装、424 动作、0 阻塞、POL-21 15/15、POL-23 ready** |
| 业务清理安全校验 | `env -u NODE_PATH node --test services/api/scripts/business-zeroing-tool.test.cjs` | **74/74 通过** |
| 隔离 PG16 核心门禁（3 组） | `node services/api/prisma/run-contract-simple-takeover-local.cjs && node services/api/prisma/run-issue420-approval-center-local.cjs && node services/api/prisma/run-issue421-ledger-local.cjs` | **全部 PASSED（4/4 + 3/3 + 6/6，`worktreeClean: true`，容器自动清理）** |
| 隔离 PG16 迁移 `#372` 幂等、约束与权限完整性实测 | 一次性 `postgres:16` 容器（`runId: dc7c4bf6-f4d8-49fe-948c-3dbab7984fde`）：验证迁移前 `finance_accountant` 触发 `23514` → 连续执行迁移 `#372` 两次幂等通过 → 核验 `Position` 为 `出纳`/`会计` → 核验新约束放行 `finance_accountant` 并拦截 `employee` → 实跑编译后 `OrganizationService.evaluatePermissionIntegrity` 含全局+项目双范围出纳/会计账号 | **PASSED（`blockingIssues: 0`, `warningIssues: 0`, `containerRemoved: true`, `leakedVolumes: 0`）** |
| 官方浏览器 P0 烟雾测试 | `CI=true pnpm --filter @jiangkong/web-admin test:e2e:p0` | **15/15 活动用例通过（Desktop Chrome + WebKit Mobile，2 skipped，15.8s）** |
| 变更分档校验 | `node scripts/verify-verification-tier.mjs --base origin/main --explain` | **自动计算 T1（PR 正文须声明 `验证分档: T1`）** |

## 3. 未覆盖边界与上线前确认清单

1. **未发送真实短信**：全部自动化验证均在 `smsProvider: DISABLED` / 内存桩下执行，未向生产手机号发真实短信。
2. **本机环境差异说明**：`scripts/ops/go-live-safety-self-test.sh` 中未触碰的 `deploy-disconnect-test.py` 在本机 macOS 出现 5 秒超时（前两段 11/11 与 16/16 用例均通过），该脚本不在本次改动范围内，将由 PR 的 GitHub Actions Ubuntu CI 完整复验。
3. **尚未触碰生产与远端**：本分支尚未推送远端、未提 PR，也未对腾讯云 `jgzg-prod`、生产数据库或腾讯云 COS 执行任何写入、重启或账号角色变更。
4. **生产上线与账号切换计划（待所有者拍板）**：
   - 第一步：推送分支、创建带 `验证分档: T1` 的 PR，等待 GitHub Actions 全量门禁全绿并合入 `main`；
   - 第二步：按标准流程对 `jgzg-prod` 执行上线前全量备份、同机隔离演练 `371 -> 372`、保留完整回滚目录并发布前后端；
   - 第三步：上线验收健康后，将生产账号 **曾颖** 从「出纳（`finance_staff`）」调整为 **会计（`finance_accountant`）**（全公司 + 全部启用项目），核验 **梁昆艳** 为 **出纳（`finance_staff`）**（全公司 + 全部启用项目），并复查 `/organization/permission-integrity` 为 0 阻塞 / 0 警告。
