# P0 隐式状态机收敛、过时财务归档自动失效与资料库/资金工作台精度修复（T1 主回执）

- **日期**：2026-12-28
- **分支**：`fix/p0-implicit-state-machines`（基线 `origin/main` = `f78d6dbde`，已含 PR `#982` 与 `#983`）
- **实测候选代码 SHA**：`ccc575d7c`（`ccc575d7cbc95e8e6fdc6cca84827054f459d8a7`，16 个线性提交，28 个代码与清单改动文件；相对 `2d843dbc5` 生产代码 `0` 改动，仅将 `expense-claim-payment-reversal.spec.ts` 中触发 Gitleaks `generic-api-key` 误报的 `templateKey` 字符串字面量提取为模块常量并清理提交历史；本回执文件紧随该候选 SHA 以独立文档提交追加，无代码改动）
- **Rebase 后端一致性证明**：相对 rebase 前已全套通过的候选 `22936531d`，`git diff origin/main..HEAD -- services/ packages/` 逐字节 SHA-256 完全一致（`1430be40c15e493bfdb85e1da3600a85bb4aeab007187b523eef49c21688f088`）
- **自动计算分档**：`T1`（`pnpm verify:verification-tier:local` 触发资金/付款/报销/档案/审批核心路径）
- **数据库迁移**：**0 个新增迁移**（`prisma/` 目录 `0` 改动，全部兼容 `jiangkong_runtime` 最小权限 `SELECT, INSERT, UPDATE`，零 `DELETE`）
- **生产触碰**：**0 次**（未触碰 `jgzg-prod`、生产数据库或腾讯云 COS）

## 一、业务所有者确认的 3 项核心决策与修复范围

1. **决策 1（方案 B：显式只读标志 + 精准凭证状态机）**
   - `packages/shared-domain/src/core-flow-read-model.ts` 为 `PaymentDetailReadModel` 新增显式布尔标志 `isAffiliateDirectPayment` 与 `canAdjustApprovedAmount`；
   - `PaymentReadService`（`services/api/src/payment/payment-read.service.ts`）将 `paymentEvidenceFiles` 严格限定为 `templateKey === "payment_finance_archive"`（不再把 `approval_form` 混入证据区导致不可下载死提示），补齐串行审批可调额判定 `canActorAdjustApprovedAmountOnSerialNode()`，并在 `executionSteps()` 中精确区分：① 施工企业直付（仅对非扣减且 `basisType === "written"` 事实要求书面凭据，其余展示 `外部实付已登记`/`已附凭据`）、② 0 现金全额抵扣实付（`cashPaidCents === 0n` 排除必传凭证）、③ 全额退款/更正后净额 `<= 0n` 或历史 0 执行已付行（展示 `无需上传` 而非误报 `待补传`）；
   - `apps/web-admin/src/pages/payments/PaymentDetailPage.vue` 改用显式字段门控施工企业直付 UI、批复金额调整入口及默认可下载文件 ID（并已逐行核对与 PR `#982` 移动端审批弹窗及重置键逻辑 100% 兼容）；`EvidenceFileCards.vue` / `evidence-file-cards.config.ts` 在不可下载项上不再输出无效点击提示。
2. **决策 2（方式 1：资料库移除零星采购审批单 PDF）**
   - `ArchiveService`（`services/api/src/archive/archive.service.ts`）从 `GET /archives` 资料库列表中彻底移除 `spot_procurement_version` / `spot_procurement_payment` 审批单 PDF，完整保留零星采购历史收货单 PDF、实付凭证、发票与无票/异常证明；同步清理前端 `archive-list.config.ts` 已废弃的 `"审批已完成"` 状态筛选项并更新 `e2e/p0-browser-smoke.e2e.ts`；
   - `ArchiveBundleService`（`services/api/src/archive/archive-bundle.service.ts`）项目打包 ZIP 严格过滤掉已冲销（`status !== "confirmed"`）的报销实付凭证及未付讫报销单的 `ArchiveRecord`。
3. **决策 3（零 `DELETE`、零迁移：纯 `UPDATE` `__superseded` 自动失效过时财务归档 PDF 与审计留痕）**
   - `PaymentRefundService.recordRefund()`（`payment-refund.service.ts`）、`PaymentCorrectionService.confirm()`（`payment-correction.service.ts`）与 `ExpenseClaimService.reversePaymentExecution()`（`expense-claim.service.ts`）在退款、金额更正或报销实付冲销的同一事务内，**严禁调用 `delete`/`deleteMany`**，改为纯 `updateMany` 将过时付讫/财务归档 `PdfDocument.templateKey` 改写为 `${templateKey}__superseded`，并将关联 `ArchiveRecord.businessType` 改写为 `payment_request__superseded` / `expense_claim__superseded`；
   - 完整保留 `FileObject` 物理文件与 `approval_form` 审批单，写入结构化 `AuditLog`（`payment.pdf_archive.invalidate` / `expense_claim.reimbursement.final_pdf.invalidate`）记录 `pdfDocumentIds`、`archiveRecordIds`、`fileIds`、`reason` 与新 `__superseded` 键名；
   - `ExpenseClaimService` 付讫/放款 PDF 生成事务补齐 `SELECT "status" FROM "ExpenseClaim" WHERE "id" = $1 FOR SHARE` 串行化护栏，消除并发冲销与 PDF 生成的 TOCTOU 竞争；
   - `ArchiveService.listRecent()` 在数据库 `where`（全局与项目范围双路径，避免污染 `scanTake`）与内存双层过滤 `NOT businessType ENDS WITH "__superseded"`，确保过期归档既不泄漏到资料库，也不阻碍后续重新付款后再次生成新版 PDF。
4. **资金工作台精度与本金归还审批委托修复**
   - `FundsWorkbenchService`（`funds-workbench.service.ts`）：合同付款待付余款严格按 `COALESCE(approvedAmountCents, requestedAmountCents)` 计算并正确排除 `remainingWithdrawnCents IS NOT NULL`（SQL `countFundsViewsInTransaction` 与 JS `inView` 对 `pending_action` / `pending_funds` / `partial_payment` / `completed` 100% 对称）；零星采购付款按 `companyPaymentAmountCents - COALESCE(canceledCompanyPaymentAmountCents, 0)` 计算净应付并全面过滤 `invalidatedAt IS NULL`；
   - `principal-return-delegation.ts`：本金归还委托候选项纳入 `in_progress` 审批轮次；
   - `docs/product/manifests/web-page-actions.json`：基于最新 `origin/main`（`f78d6dbde`）精确同步 `PaymentDetailPage.vue` 新增 10 行引起的 12 条 `sourceLine` 偏移（无其它动作变更）。

## 二、28 个代码与清单改动文件（候选 SHA `ccc575d7c`，共 16 个线性提交）

- **共享领域（1 个文件）**：`packages/shared-domain/src/core-flow-read-model.ts`
- **合同付款与读模型（6 个文件）**：`services/api/src/payment/payment-read.service.ts`（+ `.spec.ts`）、`payment-refund.service.ts`（+ `.spec.ts`）、`payment-correction.service.ts`（+ `.spec.ts`）
- **报销冲销与资料库/打包（7 个文件）**：`services/api/src/expense-claim/expense-claim.service.ts`（+ `.spec.ts`、`expense-claim-payment-reversal.spec.ts`）、`services/api/src/archive/archive.service.ts`（+ `.spec.ts`）、`archive-bundle.service.ts`（+ `.spec.ts`）
- **资金工作台与审批委托（4 个文件）**：`services/api/src/funds-workbench/funds-workbench.service.ts`（+ `.spec.ts`）、`services/api/src/approval/principal-return-delegation.ts`（+ `.spec.ts`）
- **Web Admin 与 E2E（9 个文件）**：`apps/web-admin/src/pages/payments/PaymentDetailPage.vue`、`payment-approval-review-action.test.ts`（合并保留 PR `#982` 与本分支全部 15/15 用例）、`payment-detail.config.test.ts`、`apps/web-admin/src/components/EvidenceFileCards.vue`、`evidence-file-cards.config.ts`（+ `.test.ts`）、`apps/web-admin/src/pages/archives/archive-list.config.ts`（+ `.test.ts`）、`apps/web-admin/e2e/p0-browser-smoke.e2e.ts`
- **发布清单（1 个文件）**：`docs/product/manifests/web-page-actions.json`

## 三、完整 T1 验证命令与实测结果

### 3.1 最新 Rebase 后候选 `ccc575d7c`（与 `2d843dbc5` 生产代码 0 差异，基线 `origin/main` `f78d6dbde`）复验结果

| 门禁类别 | 执行命令 | 实测结果 |
| --- | --- | --- |
| 变更分档 | `pnpm verify:verification-tier:local` | 自动判定 **T1**（28 个代码/清单改动文件，PR 正文声明 `验证分档: T1`） |
| 迁移基线与零迁移检查 | `pnpm check:migration-baseline` + `git diff --name-only origin/main..HEAD -- prisma/ '*/prisma/*'` | **PASS**（424 份迁移基线 `clean`，`drift: []`，`prisma/` 改动 `0` 个） |
| 架构边界 / 业务语言 / 错误规范 | `pnpm check:architecture-boundaries && pnpm check:business-language && pnpm --filter @jiangkong/api check:business-errors` | **PASS**（扫描 1,955 生产文件 0 新增违规且顺带消除 1 项旧违规；1,301 后端 TS 文件精确允许 134 处哨兵） |
| 全站 10 项发布清单 | `pnpm inspect:release-manifests --skip-build` | **PASS（10/10 全绿）**：1,167 路由、1,058 包装 / 1,144 绑定、738 页面动作 / 0 阻塞、0 未分类路由、用户可填写入口 `ready` 722 动作 / 0 阻塞、合同工作台 `matched`、POL-21 `15/15`、POL-23 `ready`、授权清单 `ready`、全站能力矩阵 `ready` / 0 阻塞 |
| `shared-domain` 与 `api` 类型与构建 | `pnpm --filter @jiangkong/shared-domain build && exec tsc --noEmit` + `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api build && exec tsc --noEmit` | **PASS**（0 错 0 告警） |
| 前端类型 / E2E 类型 / Lint / UI 门禁 / 生产构建 | `pnpm --filter @jiangkong/web-admin exec vue-tsc --noEmit && tsc --project tsconfig.e2e.json && eslint src --ext .ts,.vue && check:ui && vite build` | **PASS**（`check:ui` 355 文件 0 违规；`vite build` 18.70s 成功） |
| 前端合并冲突单测 | `pnpm --filter @jiangkong/web-admin exec vitest run src/pages/payments/payment-approval-review-action.test.ts` | **PASS**（`15/15` 用例通过，完整保留 `#982` 与显式字段用例） |
| 前端全量 Vitest | `pnpm --filter @jiangkong/web-admin exec vitest run` | **PASS（一次全绿）**：`551/551` 测试文件、`3,789/3,789` 用例通过（61.64s） |
| 浏览器 P0 冒烟 | `CI=true pnpm --filter @jiangkong/web-admin test:e2e:p0` | **PASS**：`21 passed, 2 skipped, 0 failed`（30.3s） |

### 3.2 后端单测、CI 编排与真实隔离 PostgreSQL 16（严格禁 `DELETE` 的 `jiangkong_runtime`）实测结果

*(以下全部运行于逐字节一致的后端/共享代码 `SHA256 1430be40...88f088`，`22936531d` → `2d843dbc5` 仅 rebase 纯前端 PR `#982`/`#983`)*

| 门禁类别 | 执行命令 | 实测结果 |
| --- | --- | --- |
| `shared-domain` 单测与 Lint | `pnpm --filter @jiangkong/shared-domain lint && test` | **PASS**（`49/49` 文件，`411/411` 用例通过） |
| API ESLint & 编排契约 | `eslint` 全量触碰 API 文件 + `pnpm test:ci-orchestration` | **PASS**（0 错 0 告警；CI 编排 `293/293` 通过） |
| 后端受影响与邻近领域 Jest | `NODE_OPTIONS="--max-old-space-size=4096" pnpm --filter @jiangkong/api exec jest --config jest.runtime.config.cjs --maxWorkers=4 'src/(payment\|expense-claim\|archive\|funds-workbench\|approval\|spot-procurement)/' 'wave1-money-auth-regressions'` | **PASS**（`140/140` 非 PG 套件通过 [21 个 `.pg.spec.ts` 按设计跳过]，`2,457` 用例通过，`0` 失败） |
| **真实隔离 PG16 #1（严格禁 `DELETE` 的 `jiangkong_runtime` 全链路）** | 本地一次性 `postgres:16`（PG `16.16`，容器 `4b0b66f50a7c`，`--pull=never`，`127.0.0.1`），非超管受限角色 `jiangkong_runtime`（`rolsuper=false`, `rolbypassrls=false`，仅 `SELECT, INSERT, UPDATE`，`PdfDocument`/`ArchiveRecord` `DELETE=false`） | **PASSED（5.69s，`cleanupVerified: true`）**：① 直删 `PdfDocument`/`ArchiveRecord` 实证触发 `42501 permission denied`；② `PaymentRefundService.recordRefund`、`PaymentCorrectionService.request/confirm`、`ExpenseClaimService.reversePaymentExecution`（含真实 `ExpenseClaimPaymentExecution_reversal_check` 延迟约束触发器 + `FOR SHARE` 锁）在零 `DELETE` 下全部纯 `UPDATE` 标为 `*__superseded`、写入审计日志并支持干净再生成；③ `FundsWorkbenchService.list` 原始 SQL 与 JS 7 视图 100% 精准无报错；④ `ArchiveService.listRecent`（全局 + 项目范围）与 `ArchiveBundleService.expenseFiles` 100% 隔离 `__superseded`、已冲销凭证、未付讫档案与零采审批单 |
| 真实隔离 PG16 #2（最小权限角色契约） | `node services/api/prisma/run-runtime-role-grants-local.cjs` | **PASSED（9.55s，`jiangkong_runtime` 非超管，102 函数 0 漏授，34 活调全过，`cleanupVerified: true`）** |
| 真实隔离 PG16 #3（合同退款与更正） | `node services/api/prisma/run-issue400-financial-correction-local.cjs` | **PASSED（12.56s，1/1）** |
| 真实隔离 PG16 #4（档案检索与私密打包） | `node services/api/prisma/run-issue422-archives-local.cjs` | **PASSED（4/4 HTTP+PG16）** |
| 真实隔离 PG16 #5（审批中心与当前轮 PDF） | `node services/api/prisma/run-issue420-approval-center-local.cjs` | **PASSED（14.46s，3/3 HTTP+PG16）** |

## 四、Docker 清理证据与未覆盖边界

1. **一次性 Docker 资源清理（遵循 `docs/runbooks/local-development-docker-cleanup.md`）**：
   - 本轮创建的所有一次性 `postgres:16` 测试容器及其独占匿名卷均按确切 64 位容器 ID 执行 `docker rm --force --volumes <id>` 并经 `docker container inspect` 与 `docker volume inspect` 核验彻底移除（`cleanupVerified: true`）。
   - 收尾后 `docker ps -a` 仅保留运行前既有无关容器（`76089bae783d jk-linux-font-sim-c3e0419aa` 与 `7081dc82fff8 jgzg-ui-audit-pg16-20261206`），本次验证遗留 **`0` 容器、`0` 匿名卷**。
2. **对抗性审查结论**：独立审查员已完成两轮全量逐行复核，首轮暴露的 2 项阻塞点（`jiangkong_runtime` 禁 `DELETE` 与 `executionSteps()` 3 类合法已付误报）及 3 项非阻塞建议已通过 5 个跟进提交彻底收口，终审结论为 **`ZERO BLOCKERS`**。
3. **未覆盖边界说明**：
   - 本机默认 Node 版本为 `v24.22.3`，执行 `pnpm test:business-zeroing-tools` 时因 Node 24 下 `node --test` 注入非空 `process.execArgv` 被该工具自身防篡改护栏拒启（与本分支代码无关，GitHub Actions CI 在标准 Node 22 下执行该门禁）；
   - 非 CI 历史手工脚本 `run-f11-state-machine-local.cjs` 存在 `main` 基线既有漂移（PR `#846` 公共现金保管人分离校验拒绝旧测试夹具中由 `finance_staff` 操作 `public_cash`），本分支未改动 `payment-financial-funding.ts` 与 `f11-financial-state-machine.pg.spec.ts`；
   - 本次仅推送分支并创建 PR、持续跟踪 PR 全量 CI 门禁，**暂不合并 PR**，也不触碰 `jgzg-prod` 生产环境。
