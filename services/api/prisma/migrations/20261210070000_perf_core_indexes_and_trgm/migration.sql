-- Issue #658 (Wave 1A / T1): Core performance indexes, pg_trgm fuzzy search
-- indexes, and removal of verified redundant non-unique indexes.
--
-- Safety invariants:
--   1. Transactional DDL only (never uses online-concurrent index builds inside
--      Prisma migration.sql, avoiding SQLSTATE 25001 under prisma migrate deploy).
--   2. Zero table/column/data mutations, zero trigger/function modifications,
--      and zero changes to SHA-256 closure-pinned objects.
--   3. Every created index is non-unique (B-tree partial/expression or GIN)
--      with an identifier length <= 63 bytes and idempotent IF NOT EXISTS.
--   4. Every dropped index is strictly non-unique, non-constraint-backed
--      (not referenced by pg_constraint or runtime pg_index guards), and
--      strictly duplicated or prefix-shadowed by a full non-partial B-tree index.

BEGIN;
SET LOCAL search_path = pg_catalog, public;

-- ============================================================================
-- 1. Enable pg_trgm extension for ILIKE / substring GIN indexes
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

-- ============================================================================
-- 2. Partial B-tree indexes for all 41 unindexed jg_file_business_binding_columns()
--    columns (eliminates 41 sequential scans inside pg_advisory_xact_lock(190731, 13))
-- ============================================================================
CREATE INDEX IF NOT EXISTS "User_signatureFileId_nn_idx"
  ON public."User"("signatureFileId")
  WHERE "signatureFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractVersion_taxFactEvidenceFileId_nn_idx"
  ON public."ContractVersion"("taxFactEvidenceFileId")
  WHERE "taxFactEvidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractTaxFactRevision_evidenceFileId_nn_idx"
  ON public."ContractTaxFactRevision"("evidenceFileId")
  WHERE "evidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractTakeoverCorrection_attachmentFileId_nn_idx"
  ON public."ContractTakeoverCorrection"("attachmentFileId")
  WHERE "attachmentFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractArchiveFile_fileId_nn_idx"
  ON public."ContractArchiveFile"("fileId")
  WHERE "fileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "Settlement_preparerSignatureFileId_nn_idx"
  ON public."Settlement"("preparerSignatureFileId")
  WHERE "preparerSignatureFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "SettlementTemplateVersion_xlsxFileId_nn_idx"
  ON public."SettlementTemplateVersion"("xlsxFileId")
  WHERE "xlsxFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "SettlementTemplateVersion_previewXlsxFileId_nn_idx"
  ON public."SettlementTemplateVersion"("previewXlsxFileId")
  WHERE "previewXlsxFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "SettlementTemplateVersion_previewPdfFileId_nn_idx"
  ON public."SettlementTemplateVersion"("previewPdfFileId")
  WHERE "previewPdfFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "SettlementTemplatePreviewJob_previewXlsxFileId_nn_idx"
  ON public."SettlementTemplatePreviewJob"("previewXlsxFileId")
  WHERE "previewXlsxFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "SettlementTemplatePreviewJob_previewPdfFileId_nn_idx"
  ON public."SettlementTemplatePreviewJob"("previewPdfFileId")
  WHERE "previewPdfFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "SettlementArchiveFile_fileId_nn_idx"
  ON public."SettlementArchiveFile"("fileId")
  WHERE "fileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ProjectUpstreamSettlement_confirmSigFileId_nn_idx"
  ON public."ProjectUpstreamSettlement"("confirmationSignatureFileId")
  WHERE "confirmationSignatureFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ProjectUpstreamFundFact_confirmSigFileId_nn_idx"
  ON public."ProjectUpstreamFundFact"("confirmationSignatureFileId")
  WHERE "confirmationSignatureFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ProjectAffiliateContractFact_confirmSigFileId_nn_idx"
  ON public."ProjectAffiliateContractFact"("confirmationSignatureFileId")
  WHERE "confirmationSignatureFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ProjectAffiliateSettlementFact_confirmSigFileId_nn_idx"
  ON public."ProjectAffiliateSettlementFact"("confirmationSignatureFileId")
  WHERE "confirmationSignatureFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ProjectAffiliatePaymentFact_confirmSigFileId_nn_idx"
  ON public."ProjectAffiliatePaymentFact"("confirmationSignatureFileId")
  WHERE "confirmationSignatureFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ApprovalActionLog_signatureFileIdSnapshot_nn_idx"
  ON public."ApprovalActionLog"("signatureFileIdSnapshot")
  WHERE "signatureFileIdSnapshot" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractLayoutTemplateVersion_docxFileId_nn_idx"
  ON public."ContractLayoutTemplateVersion"("docxFileId")
  WHERE "docxFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractLayoutTemplateVersion_previewPdfFileId_nn_idx"
  ON public."ContractLayoutTemplateVersion"("previewPdfFileId")
  WHERE "previewPdfFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractLayoutPreviewJob_previewPdfFileId_nn_idx"
  ON public."ContractLayoutPreviewJob"("previewPdfFileId")
  WHERE "previewPdfFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractBill_sourceExcelFileId_nn_idx"
  ON public."ContractBill"("sourceExcelFileId")
  WHERE "sourceExcelFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractBillImport_fileId_nn_idx"
  ON public."ContractBillImport"("fileId")
  WHERE "fileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractGeneratedDocument_docxFileId_nn_idx"
  ON public."ContractGeneratedDocument"("docxFileId")
  WHERE "docxFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractGeneratedDocument_pdfFileId_nn_idx"
  ON public."ContractGeneratedDocument"("pdfFileId")
  WHERE "pdfFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractOfflineRevision_previewPdfFileId_nn_idx"
  ON public."ContractOfflineRevision"("previewPdfFileId")
  WHERE "previewPdfFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ProjectAffiliateCompanyContract_confirmSigFileId_nn_idx"
  ON public."ProjectAffiliateCompanyContract"("confirmationSignatureFileId")
  WHERE "confirmationSignatureFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "OperatingTakeoverBatch_sourceFileId_nn_idx"
  ON public."OperatingTakeoverBatch"("sourceFileId")
  WHERE "sourceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "WageApprovedSourceVersion_evidenceFileId_nn_idx"
  ON public."WageApprovedSourceVersion"("evidenceFileId")
  WHERE "evidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "InterEntityRelationshipEntry_evidenceFileId_nn_idx"
  ON public."InterEntityRelationshipEntry"("evidenceFileId")
  WHERE "evidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "InterEntityRelationshipEntry_authEvidenceFileId_nn_idx"
  ON public."InterEntityRelationshipEntry"("authorizationEvidenceFileId")
  WHERE "authorizationEvidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "InterEntityRelationshipEntry_payerVerifyFileId_nn_idx"
  ON public."InterEntityRelationshipEntry"("actualPayerVerificationEvidenceFileId")
  WHERE "actualPayerVerificationEvidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "AffiliateClearingAuthorityVersion_evidenceFileId_nn_idx"
  ON public."AffiliateClearingAuthorityVersion"("evidenceFileId")
  WHERE "evidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "InvoiceEvidenceRepairResolution_replacementFileId_nn_idx"
  ON public."InvoiceEvidenceRepairResolution"("replacementFileId")
  WHERE "replacementFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ProjectNecessaryExpenseReserveEntry_evidenceFileId_nn_idx"
  ON public."ProjectNecessaryExpenseReserveEntry"("evidenceFileId")
  WHERE "evidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ProjectFundDisputeEntry_evidenceFileId_nn_idx"
  ON public."ProjectFundDisputeEntry"("evidenceFileId")
  WHERE "evidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractProxyExecution_evidenceFileId_nn_idx"
  ON public."ContractProxyExecution"("evidenceFileId")
  WHERE "evidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "UpwardContractAmountRevision_evidenceFileId_nn_idx"
  ON public."UpwardContractAmountRevision"("evidenceFileId")
  WHERE "evidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractBankVerificationRequest_evidenceFileId_nn_idx"
  ON public."ContractBankVerificationRequest"("evidenceFileId")
  WHERE "evidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ContractBankVerificationRequest_holderEvidenceFileId_nn_idx"
  ON public."ContractBankVerificationRequest"("holderEvidenceFileId")
  WHERE "holderEvidenceFileId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "CompanyTransfer_evidenceFileId_nn_idx"
  ON public."CompanyTransfer"("evidenceFileId")
  WHERE "evidenceFileId" IS NOT NULL;

-- ============================================================================
-- 3. Hot missing B-tree, partial, and expression indexes
-- ============================================================================

-- AuditLog timeline, action filters, and duty notification receipt lookups
CREATE INDEX IF NOT EXISTS "AuditLog_createdAt_desc_idx"
  ON public."AuditLog"("createdAt" DESC);

CREATE INDEX IF NOT EXISTS "AuditLog_action_createdAt_desc_idx"
  ON public."AuditLog"("action", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "AuditLog_businessType_intentId_partial_idx"
  ON public."AuditLog"("businessType", ("metadata" ->> 'intentId'))
  WHERE ("metadata" ->> 'intentId') IS NOT NULL;

-- ApprovalActionLog delegated lookups and system_notification polling
CREATE INDEX IF NOT EXISTS "ApprovalActionLog_representedUser_instance_idx"
  ON public."ApprovalActionLog"("representedUserId", "approvalInstanceId")
  WHERE "representedUserId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ApprovalActionLog_sys_notif_kind_payment_created_idx"
  ON public."ApprovalActionLog"(
    "action",
    ("metadata" ->> 'kind'),
    ("metadata" ->> 'paymentId'),
    "createdAt"
  )
  WHERE "action" = 'system_notification';

-- RefreshToken session lookup and expiry cleanup
CREATE INDEX IF NOT EXISTS "RefreshToken_userId_revokedAt_idx"
  ON public."RefreshToken"("userId", "revokedAt");

CREATE INDEX IF NOT EXISTS "RefreshToken_expiresAt_idx"
  ON public."RefreshToken"("expiresAt");

-- ContractGeneratedDocument queue and latest-revision lookups
CREATE INDEX IF NOT EXISTS "ContractGeneratedDocument_ver_purpose_status_rev_idx"
  ON public."ContractGeneratedDocument"(
    "contractVersionId",
    "purpose",
    "status",
    "sourceRevision" DESC
  );

CREATE INDEX IF NOT EXISTS "ContractGeneratedDocument_purpose_status_idx"
  ON public."ContractGeneratedDocument"("purpose", "status");

-- FinanceRecord paymentRequestId lookup
CREATE INDEX IF NOT EXISTS "FinanceRecord_paymentRequestId_idx"
  ON public."FinanceRecord"("paymentRequestId");

-- ApprovalDelegation active window and delegator lookups
CREATE INDEX IF NOT EXISTS "ApprovalDelegation_enabled_startsAt_endsAt_idx"
  ON public."ApprovalDelegation"("enabled", "startsAt", "endsAt");

CREATE INDEX IF NOT EXISTS "ApprovalDelegation_fromUser_enabled_window_idx"
  ON public."ApprovalDelegation"("fromUserId", "enabled", "startsAt", "endsAt");

-- RBAC & project roster role lookups
CREATE INDEX IF NOT EXISTS "UserPosition_positionId_idx"
  ON public."UserPosition"("positionId");

CREATE INDEX IF NOT EXISTS "ProjectMember_positionKey_projectId_idx"
  ON public."ProjectMember"("positionKey", "projectId");

-- Core workbench recent-activity & FK lookups
CREATE INDEX IF NOT EXISTS "Contract_projectId_updatedAt_desc_idx"
  ON public."Contract"("projectId", "updatedAt" DESC);

CREATE INDEX IF NOT EXISTS "PaymentRequest_projectId_updatedAt_desc_idx"
  ON public."PaymentRequest"("projectId", "updatedAt" DESC);

CREATE INDEX IF NOT EXISTS "PaymentRequest_paymentTermsVersionId_idx"
  ON public."PaymentRequest"("paymentTermsVersionId");

CREATE INDEX IF NOT EXISTS "PaymentExecution_createdAt_desc_idx"
  ON public."PaymentExecution"("createdAt" DESC);

CREATE INDEX IF NOT EXISTS "ContractArchiveFile_createdAt_desc_idx"
  ON public."ContractArchiveFile"("createdAt" DESC);

CREATE INDEX IF NOT EXISTS "SettlementArchiveFile_createdAt_desc_idx"
  ON public."SettlementArchiveFile"("createdAt" DESC);

CREATE INDEX IF NOT EXISTS "FileObject_storageStatus_createdAt_idx"
  ON public."FileObject"("storageStatus", "createdAt");

CREATE INDEX IF NOT EXISTS "FileObject_uploadedByUserId_createdAt_idx"
  ON public."FileObject"("uploadedByUserId", "createdAt");

-- Invoice reconciliation hot procurementId + active-state lookups (invoice-ledger-read.ts)
CREATE INDEX IF NOT EXISTS "NoInvoiceConfirmation_procurementId_status_idx"
  ON public."NoInvoiceConfirmation"("procurementId", "status");

CREATE INDEX IF NOT EXISTS "InvoiceExceptionConfirmation_procurementId_status_idx"
  ON public."InvoiceExceptionConfirmation"("procurementId", "status");

CREATE INDEX IF NOT EXISTS "InvoiceAllocation_procurementId_invalidatedAt_idx"
  ON public."InvoiceAllocation"("procurementId", "invalidatedAt");

-- CompanyTransfer & CompanyTransferEvent hot filters and timeline sorts
CREATE INDEX IF NOT EXISTS "CompanyTransfer_status_createdAt_desc_idx"
  ON public."CompanyTransfer"("status", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "CompanyTransfer_sourceCompanyId_status_idx"
  ON public."CompanyTransfer"("sourceCompanyId", "status");

CREATE INDEX IF NOT EXISTS "CompanyTransfer_destinationCompanyId_status_idx"
  ON public."CompanyTransfer"("destinationCompanyId", "status");

CREATE INDEX IF NOT EXISTS "CompanyTransfer_originalTransferId_status_nn_idx"
  ON public."CompanyTransfer"("originalTransferId", "status")
  WHERE "originalTransferId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "CompanyTransferEvent_transferId_occurredAt_idx"
  ON public."CompanyTransferEvent"("transferId", "occurredAt");

CREATE INDEX IF NOT EXISTS "CompanyTransferEvent_occurredAt_desc_idx"
  ON public."CompanyTransferEvent"("occurredAt" DESC);

-- ============================================================================
-- 4. pg_trgm GIN trigram search indexes for ILIKE / substring queries
-- ============================================================================
CREATE INDEX IF NOT EXISTS "BusinessParty_name_trgm_idx"
  ON public."BusinessParty" USING GIN ("name" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "BusinessParty_creditCode_trgm_idx"
  ON public."BusinessParty" USING GIN ("unifiedSocialCreditCode" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "CompanyEntity_name_trgm_idx"
  ON public."CompanyEntity" USING GIN ("name" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "CompanyEntity_creditCode_trgm_idx"
  ON public."CompanyEntity" USING GIN ("unifiedSocialCreditCode" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "CompanyEntityVersion_name_trgm_idx"
  ON public."CompanyEntityVersion" USING GIN ("name" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "CompanyEntityVersion_creditCode_trgm_idx"
  ON public."CompanyEntityVersion" USING GIN ("unifiedSocialCreditCode" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Project_name_trgm_idx"
  ON public."Project" USING GIN ("name" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Project_code_trgm_idx"
  ON public."Project" USING GIN ("code" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "SpotProcurement_code_trgm_idx"
  ON public."SpotProcurement" USING GIN ("code" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "SpotProcurement_supplierName_trgm_idx"
  ON public."SpotProcurement" USING GIN ("supplierNameSnapshot" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "SpotProcurementVersion_reason_trgm_idx"
  ON public."SpotProcurementVersion" USING GIN ("reason" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "SpotProcurementVersion_note_trgm_idx"
  ON public."SpotProcurementVersion" USING GIN ("note" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "SpotProcurementPayment_code_trgm_idx"
  ON public."SpotProcurementPayment" USING GIN ("code" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "SpotProcurementPayment_payeeName_trgm_idx"
  ON public."SpotProcurementPayment" USING GIN ("payeeNameSnapshot" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "SpotProcurementPayment_merchantName_trgm_idx"
  ON public."SpotProcurementPayment" USING GIN ("merchantNameSnapshot" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "SpotProcurementPayment_payerCompany_trgm_idx"
  ON public."SpotProcurementPayment" USING GIN ("payerCompanyNameSnapshot" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "GeneralProcurement_code_trgm_idx"
  ON public."GeneralProcurement" USING GIN ("code" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "GeneralProcurement_reason_trgm_idx"
  ON public."GeneralProcurement" USING GIN ("reason" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "GeneralProcurement_applicantName_trgm_idx"
  ON public."GeneralProcurement" USING GIN ("applicantNameSnapshot" public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "GeneralProcurement_companyName_trgm_idx"
  ON public."GeneralProcurement" USING GIN ("companyNameSnapshot" public.gin_trgm_ops);

-- ============================================================================
-- 5. Drop 32 verified redundant non-unique, non-constraint-backed B-tree indexes
--    (each is duplicated or strictly prefix-shadowed by a retained non-partial B-tree index;
--     original DDL preserved in comments for instant rollback if ever needed)
-- ============================================================================

-- Shadowed by ActualPurchaseBatchLine_batch_order_key("batchId", "sortOrder") UNIQUE
-- Rollback: CREATE INDEX "ActualPurchaseBatchLine_batch_idx" ON public."ActualPurchaseBatchLine"("batchId");
DROP INDEX IF EXISTS public."ActualPurchaseBatchLine_batch_idx";

-- Shadowed by AssignedWageAuthorityLine_natural_key("projectId", "constructionEnterpriseAssignmentId", "wageMonth", "coverageKey") UNIQUE
-- Rollback: CREATE INDEX "AssignedWageAuthorityLine_project_assignment_month_idx" ON public."AssignedWageAuthorityLine"("projectId", "constructionEnterpriseAssignmentId", "wageMonth");
DROP INDEX IF EXISTS public."AssignedWageAuthorityLine_project_assignment_month_idx";

-- Shadowed by ClearingReconciliationResolution_decision_item_no_key("decisionEventVersionId", "intentItemNo") UNIQUE
-- Rollback: CREATE INDEX "ClearingReconciliationResolution_decision_idx" ON public."ClearingReconciliationResolution"("decisionEventVersionId");
DROP INDEX IF EXISTS public."ClearingReconciliationResolution_decision_idx";

-- Shadowed by ContractTakeover_contractVersionId_key("contractVersionId") UNIQUE
-- Rollback: CREATE INDEX "ContractTakeover_contractVersionId_idx" ON public."ContractTakeover"("contractVersionId");
DROP INDEX IF EXISTS public."ContractTakeover_contractVersionId_idx";

-- Shadowed by ContractTakeover_batch_row_key("takeoverBatchId", "importRowNo") UNIQUE
-- Rollback: CREATE INDEX "ContractTakeover_takeoverBatchId_idx" ON public."ContractTakeover"("takeoverBatchId");
DROP INDEX IF EXISTS public."ContractTakeover_takeoverBatchId_idx";

-- Shadowed by ContractTakeoverBalanceAccount_takeover_type_key("takeoverId", "balanceType") UNIQUE
-- Rollback: CREATE INDEX "ContractTakeoverBalanceAccount_takeoverId_idx" ON public."ContractTakeoverBalanceAccount"("takeoverId");
DROP INDEX IF EXISTS public."ContractTakeoverBalanceAccount_takeoverId_idx";

-- Shadowed by ContractTakeoverCorrection_takeoverId_correctionType_status_idx("takeoverId", "correctionType", "status")
-- Rollback: CREATE INDEX "ContractTakeoverCorrection_takeover_idx" ON public."ContractTakeoverCorrection"("takeoverId");
DROP INDEX IF EXISTS public."ContractTakeoverCorrection_takeover_idx";

-- Shadowed by ContractTakeoverExcessEvidence_takeover_order_key("takeoverId", "displayOrder") UNIQUE
-- Rollback: CREATE INDEX "ContractTakeoverExcessEvidence_takeoverId_idx" ON public."ContractTakeoverExcessEvidence"("takeoverId");
DROP INDEX IF EXISTS public."ContractTakeoverExcessEvidence_takeoverId_idx";

-- Shadowed by ContractTakeoverHistoricalPaymentAllocation_payment_order_key("historicalPaymentId", "allocationOrder") UNIQUE
-- Rollback: CREATE INDEX "ContractTakeoverHistoricalPaymentAllocation_payment_idx" ON public."ContractTakeoverHistoricalPaymentAllocation"("historicalPaymentId");
DROP INDEX IF EXISTS public."ContractTakeoverHistoricalPaymentAllocation_payment_idx";

-- Shadowed by ContractTakeoverHistoricalPaymentVoucher_payment_order_key("historicalPaymentId", "displayOrder") UNIQUE
-- Rollback: CREATE INDEX "ContractTakeoverHistoricalPaymentVoucher_payment_idx" ON public."ContractTakeoverHistoricalPaymentVoucher"("historicalPaymentId");
DROP INDEX IF EXISTS public."ContractTakeoverHistoricalPaymentVoucher_payment_idx";

-- Shadowed by ContractTakeoverSettlementEvidence_takeover_order_key("takeoverId", "displayOrder") UNIQUE
-- Rollback: CREATE INDEX "ContractTakeoverSettlementEvidence_takeoverId_idx" ON public."ContractTakeoverSettlementEvidence"("takeoverId");
DROP INDEX IF EXISTS public."ContractTakeoverSettlementEvidence_takeoverId_idx";

-- Shadowed by ExpenseClaimAttachment_fileId_key("fileId") UNIQUE
-- Rollback: CREATE INDEX "ExpenseClaimAttachment_fileId_idx" ON public."ExpenseClaimAttachment"("fileId");
DROP INDEX IF EXISTS public."ExpenseClaimAttachment_fileId_idx";

-- Shadowed by ExpenseClaimLine_expenseClaimId_sortOrder_key("expenseClaimId", "sortOrder") UNIQUE
-- Rollback: CREATE INDEX "ExpenseClaimLine_expenseClaimId_idx" ON public."ExpenseClaimLine"("expenseClaimId");
DROP INDEX IF EXISTS public."ExpenseClaimLine_expenseClaimId_idx";

-- Shadowed by FundExecutionCaseAxisSelection_case_line_axis_key("fundExecutionCaseId", "allocationLineNo", "axis") UNIQUE
-- Rollback: CREATE INDEX "FundExecutionCaseAxisSelection_case_line_idx" ON public."FundExecutionCaseAxisSelection"("fundExecutionCaseId", "allocationLineNo");
DROP INDEX IF EXISTS public."FundExecutionCaseAxisSelection_case_line_idx";

-- Shadowed by FundMovement_payment_execution_unique("paymentExecutionId") UNIQUE
-- Rollback: CREATE INDEX "FundMovement_paymentExecutionId_idx" ON public."FundMovement"("paymentExecutionId");
DROP INDEX IF EXISTS public."FundMovement_paymentExecutionId_idx";

-- Shadowed by HWSAuthority_business_revision_key("employmentCompanyId", "projectId", "wageMonth", "positionCategoryCode", "revision") UNIQUE
-- Rollback: CREATE INDEX "HistoricalWageSummaryAuthorityVersion_bucket_idx" ON public."HistoricalWageSummaryAuthorityVersion"("employmentCompanyId", "projectId", "wageMonth");
DROP INDEX IF EXISTS public."HistoricalWageSummaryAuthorityVersion_bucket_idx";

-- Shadowed by InterEntityRelationshipEntry_case_kind_key("settlementCaseId", "entryKind") UNIQUE
-- Rollback: CREATE INDEX "InterEntityRelationshipEntry_settlementCaseId_idx" ON public."InterEntityRelationshipEntry"("settlementCaseId");
DROP INDEX IF EXISTS public."InterEntityRelationshipEntry_settlementCaseId_idx";

-- Shadowed by OperatingCostAttributionConfirmation_active_key("operatingFactId", "activeKey") UNIQUE
-- Rollback: CREATE INDEX "OperatingCostAttributionConfirmation_fact_idx" ON public."OperatingCostAttributionConfirmation"("operatingFactId");
DROP INDEX IF EXISTS public."OperatingCostAttributionConfirmation_fact_idx";

-- Shadowed by OperatingImpactEntry_factId_sourceImpactKey_key("factId", "sourceImpactKey") UNIQUE
-- Rollback: CREATE INDEX "OperatingImpactEntry_factId_idx" ON public."OperatingImpactEntry"("factId");
DROP INDEX IF EXISTS public."OperatingImpactEntry_factId_idx";

-- Shadowed by OperatingTakeoverRowMapping_source_fingerprint_key("projectId", "sourceType", "sourceBusinessId", "sourceVersion", "sourceFingerprint") UNIQUE
-- Rollback: CREATE INDEX "OperatingTakeoverRowMapping_project_source_idx" ON public."OperatingTakeoverRowMapping"("projectId", "sourceType", "sourceBusinessId");
DROP INDEX IF EXISTS public."OperatingTakeoverRowMapping_project_source_idx";

-- Shadowed by PaymentExecutionAllocation_contract_settlement_stage_idx("contractId", "settlementId", "stageId")
-- Rollback: CREATE INDEX "PaymentExecutionAllocation_contractId_idx" ON public."PaymentExecutionAllocation"("contractId");
DROP INDEX IF EXISTS public."PaymentExecutionAllocation_contractId_idx";

-- Shadowed by PaymentExecutionWagePayableBinding_execution_ref_key("paymentExecutionId", "wagePayableRefId") UNIQUE
-- Rollback: CREATE INDEX "PaymentExecutionWagePayableBinding_execution_idx" ON public."PaymentExecutionWagePayableBinding"("paymentExecutionId");
DROP INDEX IF EXISTS public."PaymentExecutionWagePayableBinding_execution_idx";

-- Shadowed by ProjectExpenseExecution_voucherFileId_key("voucherFileId") UNIQUE
-- Rollback: CREATE INDEX "ProjectExpenseExecution_voucherFileId_idx" ON public."ProjectExpenseExecution"("voucherFileId");
DROP INDEX IF EXISTS public."ProjectExpenseExecution_voucherFileId_idx";

-- Shadowed by ProjectFinancingQuota_attachmentFileId_key("attachmentFileId") UNIQUE
-- Rollback: CREATE INDEX "ProjectFinancingQuota_attachmentFileId_idx" ON public."ProjectFinancingQuota"("attachmentFileId");
DROP INDEX IF EXISTS public."ProjectFinancingQuota_attachmentFileId_idx";

-- Shadowed by ProjectFundDisputeReplacement_entry_impact_key("disputeEntryId", "operatingImpactEntryId") UNIQUE
-- Rollback: CREATE INDEX "ProjectFundDisputeReplacement_entry_idx" ON public."ProjectFundDisputeReplacement"("disputeEntryId");
DROP INDEX IF EXISTS public."ProjectFundDisputeReplacement_entry_idx";

-- Shadowed by ProjectNecessaryExpenseReserveReplacement_entry_impact_key("reserveEntryId", "operatingImpactEntryId") UNIQUE
-- Rollback: CREATE INDEX "ProjectNecessaryExpenseReserveReplacement_entry_idx" ON public."ProjectNecessaryExpenseReserveReplacement"("reserveEntryId");
DROP INDEX IF EXISTS public."ProjectNecessaryExpenseReserveReplacement_entry_idx";

-- Exact duplicate of Settlement_contractId_status_idx("contractId", "status") (retained for schema.prisma alignment)
-- Rollback: CREATE INDEX "Settlement_contract_status_idx" ON public."Settlement"("contractId", "status");
DROP INDEX IF EXISTS public."Settlement_contract_status_idx";

-- Shadowed by SpotProcurementLine_versionId_sortOrder_key("versionId", "sortOrder") UNIQUE
-- Rollback: CREATE INDEX "SpotProcurementLine_versionId_idx" ON public."SpotProcurementLine"("versionId");
DROP INDEX IF EXISTS public."SpotProcurementLine_versionId_idx";

-- Shadowed by SpotProcurementPaymentArchiveFile_archiveId_fileRole_sortOrder_key("archiveId", "fileRole", "sortOrder") UNIQUE
-- Rollback: CREATE INDEX "SpotProcurementPaymentArchiveFile_archiveId_idx" ON public."SpotProcurementPaymentArchiveFile"("archiveId");
DROP INDEX IF EXISTS public."SpotProcurementPaymentArchiveFile_archiveId_idx";

-- Shadowed by SpotProcurementPaymentExecutionVoucher_executionId_sortOrder_key("paymentExecutionId", "sortOrder") UNIQUE
-- Rollback: CREATE INDEX "SpotProcurementPaymentExecutionVoucher_paymentExecutionId_idx" ON public."SpotProcurementPaymentExecutionVoucher"("paymentExecutionId");
DROP INDEX IF EXISTS public."SpotProcurementPaymentExecutionVoucher_paymentExecutionId_idx";

-- Shadowed by SpotProcurementReceiptLine_revision_procurement_version_line_key("receiptId", "receiptRevisionNo", "procurementId", "procurementVersionId", "procurementLineId") UNIQUE
-- Rollback: CREATE INDEX "SpotProcurementReceiptLine_receiptId_receiptRevisionNo_idx" ON public."SpotProcurementReceiptLine"("receiptId", "receiptRevisionNo");
DROP INDEX IF EXISTS public."SpotProcurementReceiptLine_receiptId_receiptRevisionNo_idx";

-- Shadowed by SupplierBalanceEntry_procurementId_id_key("procurementId", "id") UNIQUE
-- Rollback: CREATE INDEX "SupplierBalanceEntry_procurementId_idx" ON public."SupplierBalanceEntry"("procurementId");
DROP INDEX IF EXISTS public."SupplierBalanceEntry_procurementId_idx";

COMMIT;
