# 合同工作台能力矩阵

> 本文件由 `scripts/inspect-contract-workbench-capabilities.mjs` 生成。静态关系不能单独证明生产零调用；“删除”必须同时具备实际 Nest route manifest 和批准观察窗口内的脱敏生产命中计数。

## 证据状态

| 证据 | 状态 |
| --- | --- |
| Controller 源码路由 | 已扫描 380 条 |
| Web API 请求 | 已扫描 167 条 |
| 实际 Nest route manifest | 已通过 `app.init()` 读取，共 1167 条；源码缺运行时 0 条，运行时缺源码 0 条 |
| 生产或生产等价旧路由命中 | 缺失；不得据静态矩阵执行删除 |
| route-usage 候选退出 | 已读取 10 条合同专项候选；物理删除授权固定为否 |

## 分类汇总

| 分类 | 数量 |
| --- | ---: |
| matched | 90 |
| frontend_without_backend | 0 |
| backend_without_frontend | 280 |
| backend_internal_only | 0 |
| legacy_candidate | 0 |
| exit_candidate | 10 |

## 不存在的页面 API wrapper

- `apps/web-admin/src/pages/contracts/ContractDetailPage.vue` 引用了不存在的 API wrapper `fetchContractLegacyDebtOffsetSummary`。
- `apps/web-admin/src/pages/contracts/ContractDetailPage.vue` 引用了不存在的 API wrapper `fetchContractRichBodyPdfBlob`。
- `apps/web-admin/src/pages/contracts/ContractListPage.vue` 引用了不存在的 API wrapper `fetchContractLegacyDebtOffsets`。
- `apps/web-admin/src/pages/contracts/use-contract-signed-archive.ts` 引用了不存在的 API wrapper `CoreFlowApiError`。
- `apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts` 引用了不存在的 API wrapper `SimpleWorkbenchApiError`。

## 能力与决策

| Method | Route | API wrapper | 生产消费者 | 分类 | 决策 | 物理删除授权 | 退出/删除缺失证据 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GET | `/approval-insights/contract-diff/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/archives/contracts/:param/bundle/download` | downloadContractArchiveBundle | apps/web-admin/src/pages/archives/ArchiveListPage.vue<br>apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| GET | `/business-parties` | listBusinessParties | apps/web-admin/src/pages/business-parties/BusinessPartyListPage.vue<br>apps/web-admin/src/pages/contracts/ExternalContractCreatePage.vue<br>apps/web-admin/src/pages/contracts/workbench/SimpleContractStep1Form.vue<br>apps/web-admin/src/pages/projects/ProjectOperatingTakeoverPage.vue<br>apps/web-admin/src/pages/temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue<br>apps/web-admin/src/pages/temporary-contract-advances/TemporaryContractAdvanceListPage.vue | matched | 保留 | 否 | — |
| POST | `/business-parties` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/business-parties/:param` | getBusinessParty | apps/web-admin/src/pages/business-parties/BusinessPartyEditorPage.vue | matched | 保留 | 否 | — |
| GET | `/business-parties/:param/maintenance-capability` | getBusinessPartyMaintenanceCapability | apps/web-admin/src/pages/business-parties/BusinessPartyEditorPage.vue | matched | 保留 | 否 | — |
| POST | `/business-parties/:param/status` | updateBusinessPartyStatus | apps/web-admin/src/pages/business-parties/BusinessPartyEditorPage.vue | matched | 保留 | 否 | — |
| POST | `/business-parties/:param/versions` | createBusinessPartyVersion | apps/web-admin/src/pages/business-parties/BusinessPartyEditorPage.vue | matched | 保留 | 否 | — |
| GET | `/business-parties/create-capability` | getBusinessPartyCreateCapability | apps/web-admin/src/pages/business-parties/BusinessPartyCreatePage.vue<br>apps/web-admin/src/pages/business-parties/BusinessPartyListPage.vue | matched | 保留 | 否 | — |
| GET | `/business-parties/creation-result` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/company-entities` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/company-entities` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/company-entities/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/company-entities/:param/history` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/company-entities/:param/history-expenses/batches` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/company-entities/:param/history-expenses/batches` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/company-entities/:param/history-expenses/batches/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/company-entities/:param/history-expenses/batches/:param/abandon` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/company-entities/:param/history-expenses/batches/:param/activation` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/company-entities/:param/history-expenses/batches/:param/confirmations` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/company-entities/:param/history-expenses/batches/:param/draft-rows/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/company-entities/:param/history-expenses/batches/:param/resubmit` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/company-entities/:param/history-expenses/batches/:param/rows/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/company-entities/:param/history-expenses/batches/:param/rows/:param/corrections` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/company-entities/:param/history-expenses/batches/:param/withdraw` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/company-entities/:param/history-expenses/capability` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/company-entities/:param/history-expenses/excel-precheck` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/company-entities/:param/history-expenses/excel-template` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/company-entities/:param/history-expenses/ledger` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/company-entities/:param/history-expenses/precheck` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/company-entities/:param/status` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/company-entities/management` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/company-entities/management-capability` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-bank-verifications` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-bank-verifications` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-bank-verifications/:param/abandon` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-bank-verifications/:param/decision` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/contract-bank-verifications/:param/draft` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-bank-verifications/:param/duty-sms` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-bank-verifications/:param/duty-sms/retry` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-bank-verifications/:param/resubmit` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-bank-verifications/:param/withdraw` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-bills/:param/excel-template` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-bills/:param/rows/:param/remainder-cancellation` | executeContractBillRemainderCancellation |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-business-scenarios` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-business-scenarios/available` | — |  | exit_candidate | 候选退出 | 否 | production_exit_candidate_zero_calls, independent_deletion_authorization |
| GET | `/contract-business-scenarios/recommendations` | — |  | exit_candidate | 候选退出 | 否 | production_exit_candidate_zero_calls, independent_deletion_authorization |
| POST | `/contract-documents/:param/retry` | retryContractDocument |  | backend_without_frontend | 补入口 | 否 | — |
| DELETE | `/contract-drafts/:param` | deletePristineContractDraft | apps/web-admin/src/pages/contracts/workbench/SimpleContractDraftActions.vue | matched | 保留 | 否 | — |
| PUT | `/contract-drafts/:param` | saveContractDraftAggregate |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-drafts/:param/bills/:param/export` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-drafts/:param/bills/:param/import-preview` | previewContractDraftBillExcelImport |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-drafts/:param/bills/:param/template` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-drafts/:param/document-body` | fetchContractDraftBody |  | backend_without_frontend | 补入口 | 否 | — |
| DELETE | `/contract-drafts/:param/edit-lease` | releaseContractDraftEditLease |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-drafts/:param/edit-lease` | acquireContractDraftEditLease |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-drafts/:param/edit-lease/heartbeat` | heartbeatContractDraftEditLease |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-drafts/:param/edit-lease/takeover` | takeOverContractDraftEditLease |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-drafts/:param/files` | uploadContractWorkbenchPrivateFile |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-drafts/:param/preview-generation` | queueContractDraftPreview |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-drafts/:param/rich-body` | getRichBody | apps/web-admin/src/pages/contracts/workbench/use-contract-word-editor.ts<br>apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| PUT | `/contract-drafts/:param/rich-body` | saveRichBody | apps/web-admin/src/pages/contracts/workbench/use-contract-word-editor.ts | matched | 保留 | 否 | — |
| GET | `/contract-drafts/:param/rich-body/counterparty-scans/:param` | fetchContractCounterpartyScan | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| POST | `/contract-drafts/:param/rich-body/generate` | generateRichBody | apps/web-admin/src/pages/contracts/workbench/use-contract-word-editor.ts<br>apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| GET | `/contract-drafts/:param/rich-body/pdf` | readRichBodyPdf | apps/web-admin/src/pages/contracts/ContractDetailPage.vue<br>apps/web-admin/src/pages/contracts/workbench/use-contract-word-editor.ts | matched | 保留 | 否 | — |
| POST | `/contract-drafts/:param/rich-body/pdf` | generateRichBodyPdf | apps/web-admin/src/pages/contracts/workbench/use-contract-word-editor.ts | matched | 保留 | 否 | — |
| GET | `/contract-drafts/:param/save-requests/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-drafts/:param/simple` | fetchSimpleContractWorkbench | apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| PUT | `/contract-drafts/:param/simple` | saveSimpleContractWorkbench | apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| POST | `/contract-drafts/:param/simple/bill/export-xlsx` | exportSimpleBillXlsx | apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| POST | `/contract-drafts/:param/simple/bill/import-xlsx` | importSimpleBillXlsx | apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| POST | `/contract-drafts/:param/simple/files` | uploadSimpleContractFile | apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| DELETE | `/contract-drafts/:param/simple/files/:param` | deleteSimpleContractFile | apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| GET | `/contract-drafts/:param/simple/files/:param` | fetchSimpleContractFileBlob | apps/web-admin/src/pages/contracts/workbench/SimpleContractAttachments.vue | matched | 保留 | 否 | — |
| POST | `/contract-drafts/:param/submission` | submitRichContractForApproval | apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| GET | `/contract-drafts/:param/submission-requests/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-drafts/:param/workbench` | fetchContractDraftWorkbench | apps/web-admin/src/pages/contracts/workbench/SimpleContractDraftActions.vue | matched | 保留 | 否 | — |
| POST | `/contract-drafts/simple` | createSimpleContractDraft | apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| GET | `/contract-economic-reviews` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-economic-reviews` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-economic-reviews/:param/abandon` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-economic-reviews/:param/decision` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/contract-economic-reviews/:param/draft` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-economic-reviews/:param/duty-sms` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-economic-reviews/:param/duty-sms/retry` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-economic-reviews/:param/resubmit` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-economic-reviews/:param/withdraw` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-economic-reviews/counterparties` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-economic-reviews/settlement-coverage` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-ended-retention/:param/hold-release` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-ended-retention/:param/holds` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-ended-retention/preview` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/contract-layout-template-versions/:param` | updateLayoutTemplateVersion | apps/web-admin/src/pages/contract-templates/LayoutTemplateEditorPage.vue | matched | 保留 | 否 | — |
| POST | `/contract-layout-template-versions/:param/clone` | cloneLayoutTemplateVersion | apps/web-admin/src/pages/contract-templates/LayoutTemplateEditorPage.vue | matched | 保留 | 否 | — |
| POST | `/contract-layout-template-versions/:param/inspection` | inspectLayoutTemplateVersion | apps/web-admin/src/pages/contract-templates/LayoutTemplateEditorPage.vue | matched | 保留 | 否 | — |
| GET | `/contract-layout-template-versions/:param/maintenance-capability` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-layout-template-versions/:param/preview-generation` | getLatestLayoutTemplatePreview | apps/web-admin/src/pages/contract-templates/LayoutTemplateEditorPage.vue | matched | 保留 | 否 | — |
| POST | `/contract-layout-template-versions/:param/preview-generation` | queueLayoutTemplatePreview | apps/web-admin/src/pages/contract-templates/LayoutTemplateEditorPage.vue | matched | 保留 | 否 | — |
| POST | `/contract-layout-template-versions/:param/publication` | publishLayoutTemplateVersion | apps/web-admin/src/pages/contract-templates/LayoutTemplateEditorPage.vue | matched | 保留 | 否 | — |
| PATCH | `/contract-layout-template-versions/:param/source-mapping` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-layout-template-versions/:param/source-mapping-confirmation` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-layout-template-versions/:param/source-positions` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-layout-template-versions/:param/stop` | stopLayoutTemplateVersion | apps/web-admin/src/pages/contract-templates/LayoutTemplateEditorPage.vue | matched | 保留 | 否 | — |
| POST | `/contract-layout-template-versions/:param/submission` | submitLayoutTemplateVersion | apps/web-admin/src/pages/contract-templates/LayoutTemplateEditorPage.vue | matched | 保留 | 否 | — |
| GET | `/contract-layout-templates` | listPublishedLayoutTemplates |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-layout-templates` | createLayoutTemplate | apps/web-admin/src/pages/contract-templates/LayoutTemplateEditorPage.vue | matched | 保留 | 否 | — |
| GET | `/contract-layout-templates/:param` | getLayoutTemplate | apps/web-admin/src/pages/contract-templates/LayoutTemplateEditorPage.vue<br>apps/web-admin/src/pages/contract-templates/LayoutTemplateReadonlyPage.vue | matched | 保留 | 否 | — |
| GET | `/contract-layout-templates/creation-capability` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-layout-templates/maintenance` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-legacy-debt-offsets` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-legacy-debt-offsets` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-legacy-debt-offsets/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-legacy-debt-offsets/:param/cancel` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-legacy-debt-offsets/:param/confirm` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/contract-legacy-debt-offsets/:param/draft` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-legacy-debt-offsets/:param/resubmit` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-legacy-debt-offsets/:param/return` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-legacy-debt-offsets/:param/reversals` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-legacy-debt-offsets/:param/withdraw` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-legacy-debt-offsets/contract-summary` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-legacy-debt-offsets/evidence-file-uploads` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-legacy-debt-offsets/options` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-number-rules` | listContractNumberRules | apps/web-admin/src/pages/contract-templates/ContractNumberRuleReadonlyPage.vue | matched | 保留 | 否 | — |
| GET | `/contract-proxy-executions` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-proxy-executions` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-proxy-executions/:param/abandon` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-proxy-executions/:param/decision` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/contract-proxy-executions/:param/draft` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-proxy-executions/:param/duty-sms` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-proxy-executions/:param/duty-sms/retry` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-proxy-executions/:param/resubmit` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-proxy-executions/:param/withdraw` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-proxy-executions/bank-options` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-relationship-ledger` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-relationship-ledger/export` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-relationship-ledger/preflight` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-rich-templates` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PUT | `/contract-rich-templates/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-rich-templates/:param/preview-pdf` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-rich-templates/:param/reset` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-takeovers/simple` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-takeovers/simple/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PUT | `/contract-takeovers/simple/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/abandonment` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/approve-review` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/bill/export-xlsx` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/bill/import-xlsx` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/cashier-reject` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/cashier-submit` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/files` | — |  | backend_without_frontend | 补入口 | 否 | — |
| DELETE | `/contract-takeovers/simple/:param/files/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-takeovers/simple/:param/files/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/finance-confirm` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/finance-reject` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/contract-takeovers/simple/:param/historical-invoiced` | updateSimpleTakeoverHistoricalInvoiced | apps/web-admin/src/pages/contracts/components/ContractInvoiceReceiptSection.vue | matched | 保留 | 否 | — |
| GET | `/contract-takeovers/simple/:param/opening-paid-corrections` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/opening-paid-corrections` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-takeovers/simple/:param/opening-paid-corrections/:param/attachment` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/opening-paid-corrections/:param/review` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/opening-paid-corrections/files` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/reject-review` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/submit-review` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-takeovers/simple/:param/withdraw` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-takeovers/simple/project-parties` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-templates` | listPublishedContractTemplates | apps/web-admin/src/pages/contract-templates/ContractScenarioReadonlyPage.vue | matched | 保留 | 否 | — |
| GET | `/contract-templates/:param` | getContractTemplate | apps/web-admin/src/pages/contract-templates/ContractTemplateReadonlyDetailPage.vue | matched | 保留 | 否 | — |
| GET | `/contract-versions/:param/bill-transitions` | fetchContractBillTransitions |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-versions/:param/bill-transitions/options` | fetchContractBillTransitionOptions |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-workbench` | listContractDrafts |  | exit_candidate | 候选退出 | 否 | production_exit_candidate_zero_calls, independent_deletion_authorization |
| GET | `/contract-workbench/:param` | fetchContractWorkbench |  | exit_candidate | 候选退出 | 否 | production_exit_candidate_zero_calls, independent_deletion_authorization |
| GET | `/contract-workbench/:param/documents` | listContractDocuments |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-workbench/:param/documents` | queueContractDocument |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-workbench/:param/negotiation-rounds` | — |  | exit_candidate | 候选退出 | 否 | production_exit_candidate_zero_calls, independent_deletion_authorization |
| GET | `/contract-workbench/:param/offline-revisions` | — |  | exit_candidate | 候选退出 | 否 | production_exit_candidate_zero_calls, independent_deletion_authorization |
| POST | `/contract-workbench/:param/settlement-mode/confirm` | confirmContractSettlementMode |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-workbench/:param/transfer` | transferContractDraft |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contract-workbench/:param/transfer-capability` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-workbench/:param/type-change` | applyContractTypeChange |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contract-workbench/:param/type-change-preview` | previewContractTypeChange |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contracts` | fetchContractLedger | apps/web-admin/src/components/JgCommandPalette.vue<br>apps/web-admin/src/pages/search/GlobalSearchPage.vue | matched | 保留 | 否 | — |
| POST | `/contracts` | createWorkbenchDraft |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contracts/:param` | fetchContractDetail | apps/web-admin/src/pages/contracts/ContractDetailPage.vue<br>apps/web-admin/src/pages/contracts/ContractSignedArchiveDualReviewSection.vue<br>apps/web-admin/src/pages/contracts/use-contract-signed-archive.ts<br>apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| POST | `/contracts/:param/abandonment` | abandonContractDraft | apps/web-admin/src/pages/contracts/workbench/SimpleContractDraftActions.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/approval` | executeContractApprovalReviewAction | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/approval-delegation` | delegateContractApproval | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/approval-transfer` | transferContractApproval | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/approval-withdrawal` | executeContractApprovalWithdrawalAction | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/archive-confirmation` | confirmContractArchive | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/archive-files` | uploadContractArchiveFile | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| GET | `/contracts/:param/archive-requests/:param` | fetchSignedContractArchiveV2Result | apps/web-admin/src/pages/contracts/use-contract-signed-archive.ts | matched | 保留 | 否 | — |
| POST | `/contracts/:param/authorizations` | setContractAuthorization |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contracts/:param/authorizations/readiness` | — |  | exit_candidate | 候选退出 | 否 | production_exit_candidate_zero_calls, independent_deletion_authorization |
| GET | `/contracts/:param/change-eligibility` | fetchContractChangeEligibility |  | exit_candidate | 候选退出 | 否 | production_exit_candidate_zero_calls, independent_deletion_authorization |
| GET | `/contracts/:param/counterparty-statement` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contracts/:param/counterparty-statement/pdf` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contracts/:param/duty-sms` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contracts/:param/duty-sms/retry` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contracts/:param/formal-files/counterparty` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contracts/:param/formal-files/counterparty` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contracts/:param/formal-files/counterparty/confirmation` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contracts/:param/formal-files/final` | uploadMutuallySignedContract | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/formal-files/final/confirmation` | confirmMutuallySignedContract | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/formal-files/final/return` | returnMutuallySignedContractForCorrection | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| GET | `/contracts/:param/invoice-receipts` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contracts/:param/invoice-receipts` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contracts/:param/invoice-receipts/:param/attachment` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contracts/:param/invoice-receipts/:param/void` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contracts/:param/invoice-receipts/files` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contracts/:param/pdf-generation` | generateContractPdfArchive | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/readiness` | checkContractSubmissionReadiness |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/contracts/:param/seal-confirmation` | confirmContractSealV2 | apps/web-admin/src/pages/contracts/use-contract-signed-archive.ts | matched | 保留 | 否 | — |
| POST | `/contracts/:param/signed-archive` | archiveSignedContractV2 | apps/web-admin/src/pages/contracts/use-contract-signed-archive.ts | matched | 保留 | 否 | — |
| POST | `/contracts/:param/signed-archive-submissions` | submitSignedContractArchiveV2 | apps/web-admin/src/pages/contracts/ContractSignedArchiveDualReviewSection.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/signed-archive-submissions/:param/confirm` | confirmSignedContractArchiveV2Review | apps/web-admin/src/pages/contracts/ContractSignedArchiveDualReviewSection.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/signed-archive-submissions/:param/return` | returnSignedContractArchiveV2Review | apps/web-admin/src/pages/contracts/ContractSignedArchiveDualReviewSection.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/signed-archive-submissions/:param/withdraw` | withdrawSignedContractArchiveV2Review | apps/web-admin/src/pages/contracts/ContractSignedArchiveDualReviewSection.vue | matched | 保留 | 否 | — |
| GET | `/contracts/:param/signed-changes` | fetchSignedContractChanges | apps/web-admin/src/pages/contracts/SignedContractChanges.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/signed-changes` | submitSignedContractChange | apps/web-admin/src/pages/contracts/SignedContractChanges.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/signed-changes/:param/abandon` | abandonSignedContractChangeDraft | apps/web-admin/src/pages/contracts/SignedContractChanges.vue | matched | 保留 | 否 | — |
| PATCH | `/contracts/:param/signed-changes/:param/draft` | updateSignedContractChangeDraft | apps/web-admin/src/pages/contracts/SignedContractChanges.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/signed-changes/:param/resubmit` | resubmitSignedContractChangeDraft | apps/web-admin/src/pages/contracts/SignedContractChanges.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/signed-changes/:param/review` | reviewSignedContractChange | apps/web-admin/src/pages/contracts/SignedContractChanges.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/signed-changes/:param/withdraw` | withdrawSignedContractChange | apps/web-admin/src/pages/contracts/SignedContractChanges.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/signing/material-change` | executeContractSigningMaterialChange | apps/web-admin/src/pages/contracts/ContractDetailPage.vue | matched | 保留 | 否 | — |
| GET | `/contracts/:param/tax-revisions` | fetchContractTaxRevisions | apps/web-admin/src/pages/contracts/EffectiveContractTaxFacts.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/tax-revisions` | submitContractTaxRevision | apps/web-admin/src/pages/contracts/EffectiveContractTaxFacts.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/tax-revisions/:param/review` | reviewContractTaxRevision | apps/web-admin/src/pages/contracts/EffectiveContractTaxFacts.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/work-completion-drafts` | saveWorkCompletionDraft | apps/web-admin/src/pages/contracts/ContractWorkCompletionSection.vue | matched | 保留 | 否 | — |
| GET | `/contracts/:param/work-completions` | fetchWorkCompletions | apps/web-admin/src/pages/contracts/ContractWorkCompletionSection.vue | matched | 保留 | 否 | — |
| PATCH | `/contracts/:param/work-completions/:param` | reviseWorkCompletionDraft | apps/web-admin/src/pages/contracts/ContractWorkCompletionSection.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/work-completions/:param/approval` | reviewWorkCompletion | apps/web-admin/src/pages/contracts/ContractWorkCompletionSection.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/work-completions/:param/submission` | submitWorkCompletion | apps/web-admin/src/pages/contracts/ContractWorkCompletionSection.vue | matched | 保留 | 否 | — |
| POST | `/contracts/:param/work-completions/:param/withdrawal` | withdrawWorkCompletion | apps/web-admin/src/pages/contracts/ContractWorkCompletionSection.vue | matched | 保留 | 否 | — |
| GET | `/contracts/create-capability` | fetchContractCreateCapabilities | apps/web-admin/src/pages/contracts/ContractTakeoverPage.vue<br>apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| GET | `/contracts/ledger-export` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contracts/lifecycle-ledger` | fetchContractLifecycleLedger | apps/web-admin/src/pages/contracts/ContractDetailPage.vue<br>apps/web-admin/src/pages/contracts/ContractListPage.vue | matched | 保留 | 否 | — |
| GET | `/contracts/payment-create-options` | fetchPaymentContractOptions | apps/web-admin/src/pages/payments/PaymentWorkbenchPage.vue | matched | 保留 | 否 | — |
| GET | `/contracts/settlement-create-options` | fetchSettlementContractOptions |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/contracts/workbench` | fetchContractWorkbenchLedger |  | exit_candidate | 候选退出 | 否 | production_exit_candidate_zero_calls, independent_deletion_authorization |
| POST | `/draft-retention/controlled-entry` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/draft-retention/preview` | fetchDraftRetentionPreview | apps/web-admin/src/pages/settings/SettingsPage.vue | matched | 保留 | 否 | — |
| GET | `/external-contract-applications` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/external-contract-applications` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/external-contract-applications/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/external-contract-applications/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/external-contract-applications/:param/abandon` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/external-contract-applications/:param/archive-confirm` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/external-contract-applications/:param/archive-upload` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/external-contract-applications/:param/confirm-seal` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/external-contract-applications/:param/review` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/external-contract-applications/:param/submit` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/external-contract-applications/:param/withdraw` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/external-contract-applications/file-uploads` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/me/workbench-summary` | fetchWorkbenchSummary |  | exit_candidate | 候选退出 | 否 | production_exit_candidate_zero_calls, independent_deletion_authorization |
| GET | `/payments/affiliate-contract-application` | fetchAffiliateContractPaymentApplication | apps/web-admin/src/pages/payments/PaymentWorkbenchPage.vue | matched | 保留 | 否 | — |
| GET | `/payments/contract-application` | fetchContractPaymentApplication | apps/web-admin/src/pages/payments/PaymentWorkbenchPage.vue | matched | 保留 | 否 | — |
| GET | `/projects/:param/affiliate-company-contracts` | fetchProjectAffiliateCompanyContracts | apps/web-admin/src/pages/projects/components/AffiliateBusinessLedgerPanel.vue<br>apps/web-admin/src/pages/projects/components/AffiliateCompanyContractPanel.vue | matched | 保留 | 否 | — |
| POST | `/projects/:param/affiliate-company-contracts` | recordProjectAffiliateCompanyContractWithUpload | apps/web-admin/src/pages/projects/components/AffiliateCompanyContractPanel.vue | matched | 保留 | 否 | — |
| POST | `/projects/:param/affiliate-company-contracts/:param/confirmation` | confirmProjectAffiliateCompanyContract | apps/web-admin/src/pages/projects/components/AffiliateCompanyContractPanel.vue | matched | 保留 | 否 | — |
| POST | `/projects/:param/affiliate-company-contracts/file-uploads` | recordProjectAffiliateCompanyContractWithUpload | apps/web-admin/src/pages/projects/components/AffiliateCompanyContractPanel.vue | matched | 保留 | 否 | — |
| POST | `/projects/:param/affiliate-contract-facts` | recordProjectAffiliateContractFact | apps/web-admin/src/pages/projects/components/AffiliateBusinessLedgerPanel.vue | matched | 保留 | 否 | — |
| POST | `/projects/:param/affiliate-contract-facts/:param/confirmation` | confirmProjectAffiliateContractFact | apps/web-admin/src/pages/projects/components/AffiliateBusinessLedgerPanel.vue | matched | 保留 | 否 | — |
| POST | `/projects/:param/affiliate-contract-facts/:param/void` | voidProjectAffiliateContractFact | apps/web-admin/src/pages/projects/components/AffiliateBusinessLedgerPanel.vue | matched | 保留 | 否 | — |
| POST | `/projects/:param/affiliate-contract-facts/file-uploads` | uploadProjectAffiliateContractPrivateFile | apps/web-admin/src/pages/projects/components/AffiliateBusinessLedgerPanel.vue | matched | 保留 | 否 | — |
| POST | `/projects/:param/close-profit/downstream-cost/attestations/contract` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/contract-takeovers` | listContractTakeovers |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers` | createContractTakeover |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/contract-takeovers/:param` | getContractTakeover |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/projects/:param/contract-takeovers/:param` | updateContractTakeover |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/abandonment` | abandonContractTakeover |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/change-baseline-confirmation` | confirmContractTakeoverChangeBaseline |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/company-entity-corrections` | submitContractTakeoverCompanyEntityCorrection |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/company-entity-corrections/:param/review` | reviewContractTakeoverCompanyEntityCorrection |  | backend_without_frontend | 补入口 | 否 | — |
| PUT | `/projects/:param/contract-takeovers/:param/contract-side` | saveContractTakeoverContractSide |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/contract-side/confirmation` | confirmContractTakeoverContractSide |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/contract-side/confirmation-withdrawal` | withdrawContractTakeoverContractSideConfirmation |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/corrections` | submitContractTakeoverCorrection |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/corrections/:param/review` | reviewContractTakeoverCorrection |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/contract-takeovers/:param/detail-export` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/evidence-files` | attachContractTakeoverEvidenceFile |  | backend_without_frontend | 补入口 | 否 | — |
| PUT | `/projects/:param/contract-takeovers/:param/finance-side` | saveContractTakeoverFinanceSide |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/finance-side/confirmation` | confirmContractTakeoverFinanceSide |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/finance-side/confirmation-withdrawal` | withdrawContractTakeoverFinanceSideConfirmation |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/finance-supplement-return` | returnContractTakeoverForFinanceSupplement |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/contract-takeovers/:param/handover` | getContractTakeoverHandover |  | backend_without_frontend | 补入口 | 否 | — |
| PUT | `/projects/:param/contract-takeovers/:param/handover` | saveContractTakeoverHandover |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/payment-evidence-files` | attachHistoricalPaymentVoucher |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/review-submission` | submitContractTakeoverReview |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/supplement-return` | returnContractTakeoverForSupplement |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/contract-takeovers/:param/tax-fact-revisions` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/tax-fact-revisions` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/projects/:param/contract-takeovers/:param/tax-fact-revisions/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/tax-fact-revisions/:param/abandonment` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/tax-fact-revisions/:param/contract-confirmation` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/tax-fact-revisions/:param/finance-review` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/:param/tax-fact-revisions/:param/finance-review-submission` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/contract-takeovers/capability` | fetchContractTakeoverProjectCapability |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/contract-takeovers/company-entity-candidates` | listHistoricalCompanyEntityCandidates |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/files` | uploadContractTakeoverPrivateFile |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/contract-takeovers/import-batches` | listContractTakeoverImportBatches |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/import-batches/:param/draft-abandonment-apply` | applyContractTakeoverBatchAbandonment |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/import-batches/:param/draft-abandonment-preview` | previewContractTakeoverBatchAbandonment |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/projects/:param/contract-takeovers/import-batches/:param/review-result` | reviewContractTakeoverImportBatch |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/import-drafts` | createContractTakeoverDraftsFromImport |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/import-precheck` | precheckContractTakeoverImport |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/contract-takeovers/import-template` | downloadContractTakeoverImportTemplate |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/imports/apply` | applyContractTakeoverExcelImport |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/contract-takeovers/imports/preview` | previewContractTakeoverExcelImport |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/contract-takeovers/ledger-export` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/owner-contracts` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/owner-contracts/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/abandon` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/confirmation` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/projects/:param/owner-contracts/:param/draft` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/resubmit` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/return` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/supplements` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/supplements/:param/abandon` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/supplements/:param/confirmation` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/projects/:param/owner-contracts/:param/supplements/:param/draft` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/supplements/:param/resubmit` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/supplements/:param/return` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/supplements/:param/void` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/supplements/:param/withdraw` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/void` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/:param/withdraw` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/owner-contracts/file-uploads` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/self-operated-general-contractor` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/signed-contract-settlements` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/signed-contract-settlements` | — |  | backend_without_frontend | 补入口 | 否 | — |
| DELETE | `/projects/:param/signed-contract-settlements/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/projects/:param/signed-contract-settlements/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/signed-contract-settlements/:param/attachments/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/signed-contract-settlements/:param/attachments/:param/download` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/signed-contract-settlements/:param/attachments/:param/download-ticket` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/signed-contract-settlements/:param/review` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/signed-contract-settlements/:param/submission` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/signed-contract-settlements/:param/withdrawal` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/signed-contract-settlements/contract-overview` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/signed-contract-settlements/contracts` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/projects/:param/signed-contract-settlements/files` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/:param/signed-contract-settlements/payment-basis` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/projects/contract-create-options` | fetchContractCreateProjects | apps/web-admin/src/pages/contracts/ContractTakeoverPage.vue<br>apps/web-admin/src/pages/contracts/ExternalContractCreatePage.vue<br>apps/web-admin/src/pages/contracts/SignedContractRecordPage.vue<br>apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts | matched | 保留 | 否 | — |
| GET | `/projects/owner-contracts/ledger` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/settlement-workbench/contract-versions/:param/import-template` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/settlement-workbench/contract-versions/:param/participant-options` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/settlement-workbench/contract-versions/:param/preview` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/settlement-workbench/contract-versions/:param/source-lines` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/settlement-workbench/projects/:param/contract-versions/:param/template-recommendations` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/temporary-contract-advances` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/temporary-contract-advances/:param` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/abandonment` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/approval` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/approval-withdrawal` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/contract-bindings` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/temporary-contract-advances/:param/draft` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/executions` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/expense-conversions` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/expense-conversions/:param/abandonment` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/expense-conversions/:param/approval` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/temporary-contract-advances/:param/expense-conversions/:param/draft` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/expense-conversions/:param/resubmission` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/expense-conversions/:param/withdrawal` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/refunds` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/revision-submission` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/:param/voucher-uploads` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/temporary-contract-advances/attachment-uploads` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/temporary-contract-advances/create-options` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/upward-contract-amount-revisions` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/upward-contract-amount-revisions` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/upward-contract-amount-revisions/:param/abandon` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/upward-contract-amount-revisions/:param/decision` | — |  | backend_without_frontend | 补入口 | 否 | — |
| PATCH | `/upward-contract-amount-revisions/:param/draft` | — |  | backend_without_frontend | 补入口 | 否 | — |
| GET | `/upward-contract-amount-revisions/:param/duty-sms` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/upward-contract-amount-revisions/:param/duty-sms/retry` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/upward-contract-amount-revisions/:param/resubmit` | — |  | backend_without_frontend | 补入口 | 否 | — |
| POST | `/upward-contract-amount-revisions/:param/withdraw` | — |  | backend_without_frontend | 补入口 | 否 | — |

## 复核结论

- 清单余量取消、签署材料变更等尚未被 route-usage 审计为 `exit_candidate` 的后端能力，如无生产消费者，保持“补入口”或经业务确认后“转内部”，不能仅因页面缺入口删除。
- route-usage 已审计的 `exit_candidate` 只能显示“候选退出”；仍缺生产观察窗口零调用证据和独立物理删除授权，不得升级为“删除”。候选一旦重新出现生产消费者，检查器失败关闭。
- `listContractDrafts`、void/restore、单行 add/update/delete/reorder 和 checkpoint 创建/恢复以实际消费者分类；route manifest、调用图及生产零命中同时成立时最多由“保留”转为“候选退出”，仍须独立物理删除授权才能删除。
- 工作台“删除纯净草稿”当前通过 `deletePristineContractDraft` 调用 `DELETE /contract-drafts/:contractVersionId`，并携带 `expectedRevision`；服务端返回 `deleting`/`deleted`。若对象清理返回 `retryable`，页面保留确认界面、冻结草稿写入，并要求再次确认同一 DELETE 请求以重试；不再委托 `abandonContractDraft` 或 `POST /contracts/:contractVersionId/abandonment`。
- 当前矩阵没有授权物理删除。Release C1 只允许在证据齐备后退出旧调用代码；checkpoint 表物理删除仍属于需独立授权的 Release C2。
