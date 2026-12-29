# 全站统一上传底座、零迁移删除/预览修复与首批 21 处页面迁移 PR 3（T1 主回执）

- **日期**：2026-12-30
- **分支**：`feat/pr3-upload-foundation`（基于 `main` `ef5ce253d54eb121d5791ebcfe64846b54e52e83`，已含 PR `#1007`、`#1013`、`#1014`；本回执编写时工作区未执行 `git commit` / `git push`）
- **自动计算分档**：`T1`（触及 `services/api/src/{file,payment,settlement,company-transfer,expense-claim}/*` 核心文件、付款、结算与费用链路，PR 正文须声明 `验证分档: T1`，不可降档）
- **数据库迁移**：**0 新增迁移**（保持基线 `#426` `20261229020000_contract_v2_archive_images_and_staff_scope` 零变更，未改动 `NON_RECEIPT_FILE_BINDINGS` 128 项中心闭包与任何既有数据库触发器）
- **生产触碰**：**0 次**（未触碰 `jgzg-prod`、生产数据库或腾讯云 COS）

## 一、核心交付汇总

### 1. 后端 4 项零迁移能力与自动化 Schema 守卫（18 文件：12 生产 + 6 单测）
1. **`DELETE /files/:fileId`（`FileService.discardUnboundUploadedFile`）**
   - `services/api/src/file/file.controller.ts` 新增 `@Delete(":fileId")` + `@ServiceScopedAuth(...)`（不加 `@RequireScopedPositions`，让全站各业务岗位均可清理本人未绑定临时上传件）；同时在既有 `GET /files/:fileId/download-ticket-capability`（`FileService.getDownloadTicketCapability`）中，仅当本人、无委托、活跃且通过同套 7 层零绑定核验（独立只读事务 fail-closed，不破坏分阶段迁移库读能力）时额外下发 `"discard_unbound_private_file"` 动作能力（零新增路由、彻底消除前端对已绑定/已入草稿箱文件发出 409 请求）。
   - `services/api/src/file/file.service.ts` + `services/api/src/file/file-discard-unbound-bindings.ts`（新增）：事务内依次校验 `User.isActive` → 获取全局绑定锁 `acquireFileBusinessBindingTransactionLock(tx)` → `SELECT ... FROM "FileObject" FOR UPDATE` → 非上传人 403（先于状态暴露）→ 已 `discarded` 幂等返回 `{ id, storageStatus: "discarded", discarded: false }` → 非 `active` / `purgeReceiptId !== null` / 桶不匹配 409 → 执行全库 7 层零引用守卫（`hasAnyBusinessFileBinding` 128 项中心表 + 收货照 + 替换链双向 + 合同富文本正文前缀、`ContractEconomicReviewFileReference`、`UserFormDraftAttachment`、`ProjectOwnerContractSupplement`、`ExternalContractApplicationFile`、`ContractV2ArchiveReview.fileIds`、同 `bucket+objectKey` 物理别名）→ 原子软标 `storageStatus = "discarded"` 并同事务写审计 `file.unbound_upload.discard` → 提交后清 Office 预览缓存并 `try/catch` 清理物理存储对象。
   - `services/api/src/file/file-discard-unbound-schema-guard.spec.ts`（新增）：自动化解析 `services/api/prisma/schema.prisma` 全量 **138** 个 `FileObject` 外键与 `*FileId`/`*FileIds` 字段（`128` 中心注册表 + `7` 额外表/JSONB 守卫 + `3` 非 `FileObject` 业务引用白名单），确保未来新迁移若漏登记立拦 CI，并覆盖权限/状态/7 层阻断/幂等/锁序回归。
2. **3 处预览修复**
   - `services/api/src/file/file.service.ts`（`assertSignedSettlementFileAccess`）：未绑定已签结算临时件放行原上传人本人同启用项目 `contract_staff`/`contract_director` 即时预览，继续拦截他人、撤权、非启用项目与非 `active` 文件。
   - `services/api/src/payment/registered-payment-execution.controller.ts` + `payment-request.service.ts` + `registered-payment-voucher-ticket.spec.ts`（新增）：`GET /payment-executions/:executionId/voucher-ticket` 新增可选 `?accessMode=preview|download`（非法值 400，默认 `"download"` 零破坏），透传至 `createDownloadTicket`。
   - `services/api/src/settlement/{dto/download-settlement-approval-pdf.dto.ts,settlement.service.ts,settlement.controller.ts}` + 单测更新：`POST /settlements/:settlementId/approval-pdf/latest` 支持可选 `disposition: "inline" | "attachment"`（默认 `"attachment"` 零破坏），已完成与办理中轮次均 100% 保留动态防泄密水印，`inline` 输出 `Content-Disposition: inline`、`Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`，并区分 `approval.form.preview` / `approval.form.download` 审计动作。
3. **新增 `POST /company-transfers/evidence-file-uploads`**
   - `services/api/src/company-transfer/{company-transfer.controller.ts,company-transfer.service.ts}` + `company-transfer-evidence-upload.spec.ts`（新增）：`@Optional() FileService` 零破坏构造器，对齐全局/项目财务及有可见项目的全局 `comprehensive_director` 上传权限，拒绝 `super_admin`/普通员工/纯审批领导 403。
4. **费用报销审后追加件零迁移软删放开**
   - `services/api/src/expense-claim/{expense-claim.controller.ts,expense-claim.service.ts}` + `expense-claim-appended-attachment-removal.spec.ts`（新增）：`POST /expense-claims/:claimId/attachments/:attachmentId/removal` 对 `stage === "appended"` 在非 `draft`/`rejected`/`voided` 态放开原追加人或 `finance_director` 软删留痕并写审计（不触发 `jg_efb_expense_claim_attachment` `UPDATE OF "fileId"` 触发器），`getActionCapability` 同步输出 `removableAttachmentIds`；继续强锁提交后 `stage === "draft"` 与 `stage === "approval_frozen"` 一律 400。

### 2. 前端统一上传底座、水印预览加固与首批 21 处页面迁移
- **统一底座与公共预览加固**：新增 `file-paste-router.ts`（全站单例智能粘贴路由，不劫持文本框/表格纯文本粘贴，多槽按 `focus > hover` 路由并受顶层弹层隔离）、`unlinked-file-cleanup.ts`（统一经 `GET /files/:fileId/download-ticket-capability` 预检 `"discard_unbound_private_file"` 后静默执行 `DELETE /files/:fileId`，彻底避免已绑定文件触发 409 请求）、`JgFileUploader.vue`（点击/拖拽/智能粘贴/移动端后置相机拍照/自动压缩/0ms 本地即时预览/失败一键重试/点 × 无气泡直删、严禁用 TDesign `z-index: 3000` 看图器、100% `--jg-*` token 零新增棘轮）；扩展 `private-file.api.ts`（`deleteUnlinkedPrivateFile` 与能力联合类型）、`company-transfer.api.ts` + `CompanyTransferPage.vue`（切换 `POST /company-transfers/evidence-file-uploads`）；加固 `JgInlineFileGallery.vue`、`JgPdfPreviewDialog.vue`（`:z-index="2550"` < 2600 水印层）与 `ExpenseClaimAttachmentGallery.vue`（去 `t-popconfirm`、`:z-index="2550"`、支持审后追加件 `removableAttachmentIds` 直删）。
- **首批 21 处业务迁移**（页面级 `<style>` 净减少 `125` 行：`10655 → 10530`，`brandColorInPages` 净降 `5` 处：`94 → 89`；组件 `ExpenseClaimAttachmentUploader.vue` 仅补 1 行 `width: 100%`）：
  - **资金域 7 页（10 上传槽）+ 老项目旧欠抵扣 1 页**：`BankFeeFormPage`、`CompanyPoolReceiptFormPage`、`FundAdvanceFormPage`、`FundCashReturnFormPage`、`NonOperatingIncomeFormPage`、`PrincipalRepaymentBackfillFormPage`、`OfflinePaidBackfillCreatePage`（4 槽补齐删除与预览）、`ContractLegacyDebtOffsetFormPage`。
  - **借款域 8 文件（9 上传槽）**：`OutboundLoanFormPage`、`OutboundLoanBackfillFormPage`、`OutboundLoanRepaymentFormPage`、`LoanBilateralOffsetFormPage`、`OutboundLoanWriteOffDetailPage`、`OutboundLoanDisbursementPanel`、`OutboundLoanWriteOffModal`、`OutboundLoanDetailPage`（2 处补传弹窗）。
  - **费用报销 3 文件**：`ExpenseClaimCreatePage`、`ExpenseClaimAttachmentUploader`、`ExpenseClaimDetailPage`（透传审后追加件 `removableAttachmentIds`）。

## 二、验证命令与实测结果

| 门禁类别 | 执行命令 | 实测结果 |
| --- | --- | --- |
| 迁移基线零漂移 | `pnpm check:migration-baseline` | **clean**：`426` 目录 0 漂移，终端迁移 `20261229020000_contract_v2_archive_images_and_staff_scope` 校验和不变 |
| 真实隔离 PG16 #1（非超管最小权限角色） | `node services/api/prisma/run-runtime-role-grants-local.cjs` | **PASSED**（`7.14s`，`candidateSha: ef5ce253d...`，`runtimeRole: jiangkong_runtime`，`runtimeSuperuser: false`，89 SQL 函数 0 漏授，32 函数 ACL + 8 红线函数/9 红线表拒绝 + 34 活调全过，`cleanupVerified: true`） |
| 真实隔离 PG16 #2（审批中心与水印 PDF HTTP） | `NODE_OPTIONS="--max-old-space-size=8192" pnpm verify:issue420-approval-center:local` | **PASSED**（`11.09s`，`1/1` 套件、`3/3` 用例全过，`publicTables: 387`，一次性 127.0.0.1 `postgres:16` 容器 `sha256:ce8115080264...`，短信关闭） |
| 真实隔离 PG16 #3（多类别报销与触发器约束） | `NODE_OPTIONS="--max-old-space-size=8192" pnpm verify:issue404-reimbursement:local` | **PASSED**（`188.87s`，`1/1` 套件、`1/1` 用例全过，`publicTables: 387`，`enforcementTriggers: 5`，`quantityCheckConstraints: 1`） |
| Docker 零残留清理核验 | 执行前后对比 `docker ps -a` 与 `docker volume ls -q \| wc -l`（按 `docs/runbooks/local-development-docker-cleanup.md`） | **0 残留**（执行前后均为同 2 个既有无关容器 `76089bae783d` / `7081dc82fff8` 与 `12` 个卷，未触碰既有资源） |
| 后端受影响 5 域 + 中心绑定守卫全量 Jest | `file` / `settlement` / `company-transfer` / `expense-claim` / `payment`（凭证与申请） / `unified-file-business-binding-guard` | **PASS** — **90 passed (2 skipped) / 92 suites，1,651 passed (2 skipped) / 1,653 tests**（`10.22s`，含 138 列自动化 Schema 守卫全过） |
| 后端静态检查、错误规范与架构边界 | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck && lint && check:business-errors && pnpm check:architecture-boundaries` | **PASS** — 0 error / 0 warning；1,093 生产 TS 文件业务错误规范通过；1,660 生产源码文件 0 新增架构违规 |
| 前端全量单测、静态、UI 严检与生产构建 | `pnpm --filter @jiangkong/web-admin test && typecheck && lint && node apps/web-admin/scripts/check-ui-rules.mjs --strict-baseline && pnpm --filter @jiangkong/web-admin build` | **PASS** — **全量 504/504 文件、3,398/3,398 用例全通过（`21.99s`，0 failed，含 `acl-alignment.regression.test.ts` 6/6）**；`vue-tsc` / `eslint` 0 error / 0 warning；`check:ui --strict-baseline` 318 文件 0 零容忍违规、0 棘轮超限（12 项存量棘轮已收紧）；`vite build` 生产构建 `11.23s` 通过 |
| UI 基线收紧与全站 10/10 发布清单门禁 | `node apps/web-admin/scripts/check-ui-rules.mjs --update-baseline` + 刷新受控清单 + `NODE_OPTIONS="--max-old-space-size=8192" pnpm inspect:release-manifests` | **PASS（10/10 全绿，0 unclassified，0 blockers）** — `891` routes / `773` wrappers / `598` actions / `582` 业务动作 + `13` 技术动作 / `POL-21` 15/15 / `POL-23` ready / `contract-mutation-authority` 34 routes / `whole-site-capability-matrix` 891 routes（已确认零废弃未跟踪派生快照残留，工作区净计 71 文件） |

## 三、零迁移边界与后续批次说明

1. **`OutboundLoanDetailPage.vue` 2 处不可变触发器补传弹窗**：对外出借协议附件与放款回单凭证底层存在数据库不可变触发器，本批严守零迁移边界，按业务所有者拍板方案落地为：**选/拖/粘即自动上传暂存 + 0ms 带水印即时预览 + 点 × 真删（调 `DELETE /files/:fileId`）重拖 → 核对无误点 1 下「确认提交锁定」绑定生效**（关闭/取消弹窗自动静默清理未提交临时文件）。
2. **其余受不可变触发器锁死的 2 处与全站剩余 57 处入口**：`RegisteredPaymentVoucher` 实付后补凭证、`ProjectAffiliateBusinessEvidence` 联营业务证据（与上述 2 处同类不可变触发器边界），以及合同/归档/结算/采购/工程/组织等其余 57 处上传入口，均规划在后续 **PR 4 / PR 5** 分批迁移收口，不阻塞本批底座与首批 21 处上线。
3. **提交、PR CI 与合并后盯绿**：本地合流并确认全量前后端测试、`check:ui --strict-baseline`、`vite build` 与 `inspect:release-manifests` 10/10 全绿后，小步本地提交并推分支建 PR（正文声明 `验证分档: T1`），完整盯绿 PR CI 与合入 `main` 后全量 CI；本批未触碰生产环境。
