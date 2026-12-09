# 2026-12-09 T1 验证回执：第二批费用报销 7 处高危漏洞修复、方案 A 三类整合与手机单屏重构

- **候选分支与基线**：`feat/expense-claim-consolidation-and-fixes`（基于第一批 PR #624 最新提交 `942de479b`，推进迁移基线 `377 -> 378`）
- **验证分档**：`T1`（涉及数据库迁移 `#378`、公共现金凭证日期校验函数、资金/报销审批与权限控制、私有凭证/归档 PDF 访问控制、台账金额口径与导出）
- **变更范围**：
  1. **数据库迁移 `#378`**（`services/api/prisma/migrations/20261209210000_expense_direct_payment_and_beijing_date/migration.sql`，SHA-256 `a5ecf5facd51fe6dace06ae2e7cb1f9fb0a8c6702ef4ae946ac795fb872cda77`）：
     - 放宽 `ExpenseClaim_fact_witness_tuple_check`，允许公司日常（`projectId IS NULL`）无批次的 `incidental_expense`（无合同直接付款）与 `loan`（暂支备用金）在并联审批下免填历史事实证明人，同时保留半残证明人元组拦截；
     - 更新 `public.jg_record_expense_public_cash_voucher` 日期校验口径为北京时间日历日 `(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date`，解决北京时间 00:00–07:59 登记当日实付被误判为未来日期的问题；
     - 同步更新 378 迁移基线清单（`database-dynamic-gate-manifest.json`、`dynamic-gate-353.cjs`、`local-staged-tail-qualification.cjs`、`run-database-dynamic-gate-local.cjs`、`pol21-cross-domain-acceptance.mjs`）。
  2. **修复体检报告第 1.3 节全部 7 处报销高危漏洞**：
     - **漏洞 1（事后补传附件）**：在 `getMine` 与 `appendAttachment` 补齐代办单据真实 `applicantUserId` 的补传资格（结合第一批已开放的 21 岗 `expense_claim.attachment.append` 权限）；
     - **漏洞 2（详情 404 断层）**：非草稿单据向董事长、总经理、副总经理、财务主管/会计/出纳、综合部主管及本项目项目经理开放详情只读（独立于补传权限），彻底消除董事长/总经理或签后另一方 404 与副总经理点台账进详情 404；
     - **漏洞 3（私有凭证与非项目归档 PDF 403）**：`FileService` 新增 `resolveExpenseClaimBusinessFileAccess` 与共享 `canActorReadExpenseClaimFile` / `canActorReadLoanAccountFile`，打通公司补付凭证、暂支放款凭证、余款退回凭证以及无项目 `approval_form` / `expense_claim_final_payment_a5` / `expense_claim_loan_final_disbursement_a5` 的权限校验，并在详情页与资金明细上补齐「下载凭证」「下载归档 PDF」按钮；
     - **漏洞 4（台账待付虚高、导出丢列与类别缺失）**：前后端台账与导出「待付金额」统一扣除 `fundedAmountCents`；支持前端列键别名映射避免导出静默丢 3 列；修复 `expense-claim.api.ts` 字面量 `${fallback}` 字符串；非跨项目岗台账补查 `ExpenseClaimLine` 显示真实费用类别；补齐 10 个 `procurement_*` 综合采购类别中文名；
     - **漏洞 5（凌晨 00:00–07:59 付款日期报错）**：前后端付款、放款、退回及费用明细默认发生日期统一按 `Asia/Shanghai` 北京时间日历日校验与初始化；
     - **漏洞 6（公司日常付款短信与切换主体漏发）**：取消 `ExpenseClaimFundingNotificationService` 跳过非项目公司户报销/直付的拦截，并在 `adjustPaymentSubject` 切换付款主体后自动重新入队并触发新付款方待办短信；
     - **漏洞 7（草稿编辑、退回借款放弃、完整银行账号与 PDF 展示）**：允许编辑未提交草稿及退回草稿；补齐草稿编辑期 `paymentSubjectCompanyEntities` 下拉数据源与收款方式/户名/开户行/账号及独立分类修改；详情概览、登记付款页与付款工作台展示完整银行账号并提供一键「复制账号」；解除退回 `loan` 隐藏「放弃申请」的限制；修复暂支放款归档 PDF 放款渠道打印 `￥0.00` 及英文 `bank_transfer` 原码。
  3. **方案 A 三类整合与手机端单屏重构**：
     - 取消导航中的独立「其他项目付款」入口，旧路由 `/其他项目付款` 自动重定向至 `/费用与报销工作台?type=incidental_expense`；
     - 「费用与报销工作台」提供三类业务筛选（`员工报销` / `无合同直接付款` / `暂支备用金`），`无合同直接付款` 全员可发起，支持项目（4 岗并联）与公司日常（3 岗并联）；
     - `ExpenseClaimCreatePage.vue` 取消 4 步强制向导改为单屏分段表单，报销总金额由费用明细自动汇总，提供「保存草稿」与「保存并提交审批」双动作；`ExpenseClaimLineEditor.vue` 在移动端自动切换为竖排卡片并折叠次要选填项。
- **本地单测、类型、UI 与清单核验**：
  - `services/api` `typecheck`、`lint`、`build`：**全部通过**；
  - `services/api` 受影响领域 Jest 回归（`expense-claim`、`file`、`me`、`general-procurement`，含新增 8 项 `expense-claim-batch2-fixes.service.spec.ts`）：**45/45 活跃套件通过（886/886 活跃用例通过，2 个 PG 专测套件按预期跳过）**；
  - `apps/web-admin` `vue-tsc --noEmit`、`eslint`、`check:ui`、`vite build`：**全部通过**；
  - `apps/web-admin` 全量 Vitest（含新增 `expense-claim-batch2-ux.structure.test.ts`）：**244/244 套件通过（1,969/1,969 用例通过）**；
  - `pnpm check:migration-baseline`（378 迁移基线清洁 + `CANDIDATE378` 哈希匹配）、`pnpm check:business-language`、`pnpm test:ci-orchestration`（**266/266 通过**）、`pnpm inspect:release-manifests`（**869 routes / 767 wrappers / 439 actions / 0 blockers / POL-21 15/15 / POL-23 ready**）：**全部通过**。
- **真实隔离 PostgreSQL 16 验证**：
  - 环境：本机一次性 `postgres:16` 容器（`imageId: sha256:ce8115080264...`，仅监听 `127.0.0.1:15438`），完整应用 `schema.prisma` + `#377` / `#378` 约束与 `SECURITY DEFINER` 函数，并以受限非超级用户角色 `jiangkong_runtime`（显式撤销 `OperatingLedgerWriteSecret` 读取与 `SCHEMA public CREATE` 权限）执行全部真实事务；
  - 结果：**7/7 真实数据库断言通过**：
    1. 公司日常 `incidental_expense`（`projectId = NULL`、`factWitnessUserId = NULL`）写入通过；
    2. 公司日常 `loan`（`projectId = NULL`、`factWitnessUserId = NULL`）写入通过；
    3. 半残证明人元组仍被 `ExpenseClaim_fact_witness_tuple_check` 拦截；
    4. 未关联采购单却选 `procurement_*` 分类仍被 `ExpenseClaim_incidental_expense_category_check` 拦截；
    5. 受限运行角色无法直接读取 `OperatingLedgerWriteSecret`（`insufficient_privilege`）；
    6. `jg_record_expense_public_cash_voucher` 拦截北京明日日期（`EXPENSE_PUBLIC_CASH_VOUCHER_CLAIM`）；
    7. `jg_record_expense_public_cash_voucher` 放行北京当日日期并成功写入执行记录（`exec_id=c548b20b-ede6-4971-982d-72a66d79d3a5`）。
  - 资源清理：`docker rm --force --volumes` 已清除容器与匿名卷（`containerGone=true`, `volumeGone=true`）。
- **未覆盖边界**：
  - 第三批可选增强（记住个人常用银行卡、「复制再报一笔」、已批准待付款受控作废退回、历史废弃接口彻底清理）按计划留待后续批次；
  - 本回执覆盖本地单测、清单门禁与隔离 PG16 受限角色真实事务验证；推送分支、创建第二批 PR 与后续生产发布均待所有者确认后执行。
