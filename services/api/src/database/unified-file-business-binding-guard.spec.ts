import { readFileSync } from "node:fs";
import { join } from "node:path";

const migration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260719100000_unified_file_business_binding_guard/migration.sql"
  ),
  "utf8"
);
const handwrittenSignatureBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260723200000_handwritten_signature_file_binding_guard/migration.sql"
  ),
  "utf8"
);
const employeeLoanDisbursementBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260723213100_employee_loan_disbursement_file_binding_guard/migration.sql"
  ),
  "utf8"
);
const expenseClaimAttachmentBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260723214000_expense_claim_attachment_file_binding_guard/migration.sql"
  ),
  "utf8"
);
const expenseClaimPaymentExecutionBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260724100000_expense_claim_payment_execution_and_repayment_reversal/migration.sql"
  ),
  "utf8"
);
const contractDraftBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260728100000_contract_draft_aggregate_foundation/migration.sql"
  ),
  "utf8"
);
const currentBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260728132000_contract_takeover_correction_ledger/migration.sql"
  ),
  "utf8"
);
const upstreamFundBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260728136000_project_upstream_fund_facts/migration.sql"
  ),
  "utf8"
);
const affiliateBusinessBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260728137000_project_affiliate_business_facts/migration.sql"
  ),
  "utf8"
);
const affiliateCompanyContractBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260728138000_project_affiliate_company_contract/migration.sql"
  ),
  "utf8"
);
const paymentExecutionBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260728139000_payment_execution_idempotency/migration.sql"
  ),
  "utf8"
);
const projectExpenseExecutionBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260728140000_project_expense_execution_idempotency/migration.sql"
  ),
  "utf8"
);
const projectFinancingQuotaRequestBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260802010000_project_financing_quota_request_idempotency/migration.sql"
  ),
  "utf8"
);
const operatingTakeoverBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260816110000_pol10_operating_takeover/migration.sql"
  ),
  "utf8"
);
const wageStatementBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260827270000_pol12a_wage_statement_source_and_versions/migration.sql"
  ),
  "utf8"
);
const interEntityRelationshipBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260828072000_pol13b_inter_entity_relationship_file_binding/migration.sql"
  ),
  "utf8"
);
const payerAttestationBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260828073000_pol13b_payer_attestation_lineage/migration.sql"
  ),
  "utf8"
);
const payerAuthorityBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260828080000_pol13b_payer_authority_and_relation_guards/migration.sql"
  ),
  "utf8"
);
const fundExecutionBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260831120000_pol13d_fund_execution_v7/migration.sql"
  ),
  "utf8"
);
const affiliateClearingAuthorityBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260901090000_pol214_affiliate_clearing_authority/migration.sql"
  ),
  "utf8"
);
const invoiceLedgerRepairBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260907130000_pol260_invoice_ledger_repair/migration.sql"
  ),
  "utf8"
);
const necessaryExpenseReserveBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260910170000_pol279_necessary_expense_reserve/migration.sql"
  ),
  "utf8"
);
const projectFundDisputeBindingMigration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260911140000_pol280_project_fund_dispute/migration.sql"
  ),
  "utf8"
);
const procurementBindingMigration = readFileSync(join(process.cwd(), "prisma/migrations/20261015150000_general_procurement/migration.sql"), "utf8");
const contractArchiveEvidenceMigration = readFileSync(
  join(process.cwd(), "prisma/migrations/20261108220000_contract_archive_v2_authority/migration.sql"),
  "utf8"
);
const contractReviewRetentionMigration = readFileSync(
  join(process.cwd(), "prisma/migrations/20261109110000_contract_direct_review_retention_v1/migration.sql"),
  "utf8"
);
const temporaryContractAdvanceMigration = readFileSync(
  join(process.cwd(), "prisma/migrations/20261208200000_temporary_contract_advance/migration.sql"),
  "utf8"
);
const registeredVoucherPreparedSource = readFileSync(
  join(process.cwd(), "prisma/prepared/task16/registered-voucher.sql"),
  "utf8"
);
const archiveVoucherBindings = [
  ...contractArchiveEvidenceMigration.matchAll(/UNION ALL VALUES\s*(\('ContractArchiveEvidenceFile','fileId',TRUE\))/gu),
  ...registeredVoucherPreparedSource.matchAll(/UNION ALL VALUES\s*(\('RegisteredPaymentVoucher','fileId',TRUE\))/gu)
].map(match => match[1]).join("\n");
const schema = readFileSync(
  join(process.cwd(), "prisma/schema.prisma"),
  "utf8"
);

function schemaFileBindings(): string[] {
  const bindings: string[] = [];
  const models = /^model\s+([A-Za-z][A-Za-z0-9]*)\s+\{([\s\S]*?)^\}/gmu;
  for (const modelMatch of schema.matchAll(models)) {
    const [, modelName, body] = modelMatch;
    const fields =
      /^\s+([A-Za-z][A-Za-z0-9]*(?:FileId|FileIdSnapshot)|fileId)\s+String\??(?:\s|$)/gmu;
    for (const fieldMatch of body.matchAll(fields)) {
      const binding = `${modelName}.${fieldMatch[1]}`;
      // The first two are archive parent FKs (ContractArchiveFile.id, not FileObject.id).
      // ContractEconomicReviewFileReference uses its dedicated physical retention guard.
      // TemporaryContractAdvance file columns use their dedicated physical guard in migration 366
      // plus NON_RECEIPT_FILE_BINDINGS without mutating the SHA-256-sealed upward closure routine.
      if (binding === "ContractArchiveEvidenceFile.archiveFileId" ||
          binding === "ContractV2ArchiveReview.archiveFileId" ||
          binding === "ContractEconomicReviewFileReference.fileId" ||
          binding === "TemporaryContractAdvanceAttachment.fileId" ||
          binding === "TemporaryContractAdvanceExecution.voucherFileId" ||
          binding === "TemporaryContractAdvanceRefund.voucherFileId" ||
          binding === "ProjectCashReturnRegistration.evidenceFileId" ||
          binding === "ProjectOwnerContractSupplement.fileId" ||
          binding === "ExternalContractApplicationFile.fileId" ||
          binding === "OfflinePaidBackfillRecord.approvalProofFileId" ||
          binding === "OfflinePaidBackfillRecord.paymentVoucherFileId" ||
          binding === "OfflinePaidBackfillRecord.invoiceFileId" ||
          binding === "OfflinePaidBackfillRecord.repaymentVoucherFileId" ||
          binding === "RegisteredFundAdvanceReceipt.evidenceFileId" ||
          binding === "NonOperatingIncomeRegistration.evidenceFileId" ||
          binding === "PrincipalRepaymentBackfillRecord.evidenceFileId" ||
          binding === "RegisteredCompanyTransferExecution.voucherFileId" ||
          binding === "BankFeeRegistration.evidenceFileId" ||
          binding === "OutboundLoan.evidenceFileId" ||
          binding === "OutboundLoanDisbursement.voucherFileId" ||
          binding === "OutboundLoanRepayment.evidenceFileId" ||
          binding === "PaymentExecutionOutboundLoanOffset.crossPartyEvidenceFileId" ||
          binding === "OutboundLoanWriteOff.evidenceFileId" ||
          binding === "LoanBilateralOffsetRecord.evidenceFileId" ||
          binding === "ExpenseClaimPaymentBatch.voucherFileId" ||
          binding === "UserFormDraftAttachment.fileId" ||
          binding === "ContractLegacyDebtOffset.evidenceFileId" ||
          binding === "CompanyPoolReceipt.evidenceFileId" ||
          binding === "GeneralProcurementCloseAttachment.fileId" ||
          binding === "SpotProcurementCloseAttachment.fileId" ||
          binding === "ContractInvoiceReceipt.attachmentFileId") continue;
      bindings.push(binding);
    }
  }
  return bindings.sort();
}

const ownerSettlementVoucherBindingMigration = readFileSync(join(process.cwd(),
  "prisma/migrations/20261118185000_project_owner_settlement_voucher_binding/migration.sql"), "utf8");
const signedSettlementBindingMigration = readFileSync(join(process.cwd(),
  "prisma/migrations/20261119007500_signed_change_and_settlement_attachment_file_binding/migration.sql"), "utf8");
const projectCashReturnBindingMigration = readFileSync(join(process.cwd(),
  "prisma/migrations/20261208210000_project_cash_return_registration/migration.sql"), "utf8");
const historicalReceiptsMigration385 = readFileSync(join(process.cwd(),
  "prisma/migrations/20261210160000_historical_receipts_and_non_operating_income/migration.sql"), "utf8");
const companyTransferV2Migration395 = readFileSync(join(process.cwd(),
  "prisma/migrations/20261214170000_company_transfer_v2_fund_linkage/migration.sql"), "utf8");

const contractLedgerBindings=["20261019210000_contract_proxy_execution","20261019230000_upward_contract_amount_revision","20261020000000_contract_bank_verification_entry","20261020120000_company_transfer"].map(name=>readFileSync(join(process.cwd(),"prisma/migrations",name,"migration.sql"),"utf8")).join("\n");
function migrationBindings(): Array<{
  binding: string;
  exclusive: boolean;
}> {
  return Array.from(
      `${affiliateBusinessBindingMigration}\n${affiliateCompanyContractBindingMigration}\n${operatingTakeoverBindingMigration}\n${wageStatementBindingMigration}\n${interEntityRelationshipBindingMigration}\n${payerAttestationBindingMigration}\n${payerAuthorityBindingMigration}\n${fundExecutionBindingMigration}\n${affiliateClearingAuthorityBindingMigration}\n${invoiceLedgerRepairBindingMigration}\n${necessaryExpenseReserveBindingMigration}\n${projectFundDisputeBindingMigration}\n${procurementBindingMigration}\n${contractLedgerBindings}\n${ownerSettlementVoucherBindingMigration}\n${signedSettlementBindingMigration}\n${archiveVoucherBindings}`.matchAll(
      /\('([^']+)'\s*,\s*'([^']+)'\s*,\s*(TRUE|FALSE)\)/gu
    ),
    (match) => ({
      binding: `${match[1]}.${match[2]}`,
      exclusive:
        match[3] === "TRUE" ||
        `${match[1]}.${match[2]}` === "PaymentExecution.voucherFileId" ||
        `${match[1]}.${match[2]}` ===
          "ProjectExpenseExecution.voucherFileId" ||
        `${match[1]}.${match[2]}` ===
          "ProjectFinancingQuota.attachmentFileId"
    })
  );
}

describe("unified file business binding migration", () => {
  it("accounts for every current registry-bound FileObject reference in migration or prepared source", () => {
    const registered = migrationBindings().map(({ binding }) => binding);
    expect(registered).toHaveLength(105);
    expect(new Set(registered).size).toBe(registered.length);
    expect(registered.sort()).toEqual(schemaFileBindings());
    expect(contractDraftBindingMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "fileId" ON "ContractDraftAttachment"'
    );
    expect(currentBindingMigration).toContain(
      "('ProjectFinancingQuota','terminationSignatureFileId',FALSE)"
    );
    expect(currentBindingMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "terminationSignatureFileId"'
    );
    expect(necessaryExpenseReserveBindingMigration).toContain(
      "('ProjectNecessaryExpenseReserveEntry', 'evidenceFileId', FALSE)"
    );
    expect(necessaryExpenseReserveBindingMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "evidenceFileId" ON "ProjectNecessaryExpenseReserveEntry"'
    );
    expect(projectFundDisputeBindingMigration).toContain(
      "('ProjectFundDisputeEntry', 'evidenceFileId', FALSE)"
    );
    expect(projectFundDisputeBindingMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "evidenceFileId" ON "ProjectFundDisputeEntry"'
    );
    expect(upstreamFundBindingMigration).toContain(
      "('ProjectUpstreamFundFact','evidenceFileId',FALSE)"
    );
    expect(upstreamFundBindingMigration).toContain(
      "('ProjectUpstreamFundFact','confirmationSignatureFileId',FALSE)"
    );
    expect(upstreamFundBindingMigration).toContain(
      "('ProjectUpstreamSettlement','confirmationSignatureFileId',FALSE)"
    );
    expect(fundExecutionBindingMigration).toContain(
      "('VerifiedBankTransactionObservation', 'verificationEvidenceFileId', FALSE)"
    );
    expect(fundExecutionBindingMigration).toContain(
      "('VerifiedBankTransactionObservation', 'transactionEvidenceFileId', FALSE)"
    );
    expect(invoiceLedgerRepairBindingMigration).toContain(
      "('InvoiceEvidenceRepairResolution', 'replacementFileId', FALSE)"
    );
    expect(invoiceLedgerRepairBindingMigration).toContain(
      `"tableName" = 'InvoiceEvidenceRepairResolution'`
    );
    expect(invoiceLedgerRepairBindingMigration).toContain(
      `"columnName" = 'replacementFileId'`
    );
    expect(invoiceLedgerRepairBindingMigration).not.toContain(
      "jg_efb_invoice_evidence_repair_resolution"
    );
  });

  it("keeps the archive parent FK separate and protects retained review files with their dedicated guard", () => {
    expect(contractArchiveEvidenceMigration).toContain(
      'FOREIGN KEY ("archiveFileId", "contractVersionId") REFERENCES public."ContractArchiveFile"'
    );
    expect(contractReviewRetentionMigration).toContain(
      '"fileId" TEXT NOT NULL REFERENCES public."FileObject"("id") ON UPDATE RESTRICT ON DELETE RESTRICT'
    );
    expect(contractReviewRetentionMigration).toContain(
      'CREATE TRIGGER "FileObject_contract_direct_review_retention_v1"\nBEFORE INSERT OR UPDATE OR DELETE ON public."FileObject"'
    );
    expect(contractReviewRetentionMigration).toContain('r."fileId"=OLD."id" OR r."objectKey"=OLD."objectKey"');
    expect(projectCashReturnBindingMigration).toContain('CREATE TRIGGER jg_efb_project_cash_return_evidence');
    expect(projectCashReturnBindingMigration).toContain('REFERENCES public."FileObject"("id") ON DELETE RESTRICT');
    expect(projectCashReturnBindingMigration).not.toContain('ON public."FileObject"');
    expect(historicalReceiptsMigration385).toContain('CREATE TRIGGER jg_efb_registered_fund_advance_evidence');
    expect(historicalReceiptsMigration385).toContain('CREATE TRIGGER jg_efb_non_operating_income_evidence');
    expect(historicalReceiptsMigration385).toContain('pg_advisory_xact_lock(190731, 13)');
    expect(historicalReceiptsMigration385).toContain('REFERENCES public."FileObject"("id") ON DELETE RESTRICT');
    expect(historicalReceiptsMigration385).not.toContain('ON public."FileObject"');
    expect(historicalReceiptsMigration385).not.toContain('CREATE OR REPLACE FUNCTION public.jg_file_business_binding_columns');
    expect(historicalReceiptsMigration385).not.toContain('CREATE FUNCTION public.jg_file_business_binding_columns');
    expect(companyTransferV2Migration395).toContain('CREATE TRIGGER jg_efb_company_transfer_execution_voucher');
    expect(companyTransferV2Migration395).toContain('pg_advisory_xact_lock(190731, 13)');
    expect(companyTransferV2Migration395).toContain('REFERENCES public."FileObject"("id") ON DELETE RESTRICT');
    expect(companyTransferV2Migration395).not.toContain('ON public."FileObject"');
    expect(companyTransferV2Migration395).not.toContain('CREATE OR REPLACE FUNCTION public.jg_file_business_binding_columns');
    expect(companyTransferV2Migration395).not.toContain('CREATE FUNCTION public.jg_file_business_binding_columns');
  });

  it("protects TemporaryContractAdvance file columns with a dedicated advisory-locked physical guard", () => {
    expect(temporaryContractAdvanceMigration).toContain("pg_advisory_xact_lock(190731, 13)");
    expect(temporaryContractAdvanceMigration).toContain(
      "public.jg_has_exclusive_file_business_binding(candidate_file_id)"
    );
    expect(temporaryContractAdvanceMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "fileId" ON public."TemporaryContractAdvanceAttachment"'
    );
    expect(temporaryContractAdvanceMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "voucherFileId" ON public."TemporaryContractAdvanceExecution"'
    );
    expect(temporaryContractAdvanceMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "voucherFileId" ON public."TemporaryContractAdvanceRefund"'
    );
    expect(temporaryContractAdvanceMigration).toContain(
      'FOREIGN KEY ("fileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT'
    );
    expect(temporaryContractAdvanceMigration).toContain(
      'FOREIGN KEY ("voucherFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT'
    );
  });

  it("preserves every existing exclusive spot and invoice fact", () => {
    const exclusive = migrationBindings()
      .filter((entry) => entry.exclusive)
      .map(({ binding }) => binding)
      .sort();
    expect(exclusive).toEqual([
      "ContractArchiveEvidenceFile.fileId",
      "ContractProxyExecution.evidenceFileId",
      "ContractSignedChange.appendixFormalFileId",
      "ContractTakeoverExcessEvidence.fileId",
      "ContractTakeoverHistoricalPaymentVoucher.fileId",
      "ContractTakeoverSettlementEvidence.fileId",
      "ExpenseClaimAttachment.fileId",
      "ExpenseClaimPaymentExecution.voucherFileId",
      "InterEntityRelationshipEvidenceClaim.fileId",
      "InvoiceExceptionConfirmation.proofFileId",
      "InvoiceRecord.fileId",
      "NoInvoiceConfirmation.proofFileId",
      "PaymentExecution.voucherFileId",
      "PaymentExecutionPayerAttestation.proxyAuthorizationEvidenceFileId",
      "ProjectAffiliateBusinessEvidence.fileId",
      "ProjectAffiliateCompanyContract.fileId",
      "ProjectAffiliateContractFact.evidenceFileId",
      "ProjectAffiliatePaymentFact.evidenceFileId",
      "ProjectAffiliateSettlementFact.evidenceFileId",
      "ProjectExpenseExecution.voucherFileId",
      "ProjectFinancingQuota.attachmentFileId",
      "RegisteredPaymentVoucher.fileId",
      "SettlementRecoveryEntry.evidenceFileId",
      "SignedContractSettlementAttachment.fileId",
      "SpotProcurementPaymentAttachment.fileId",
      "SpotProcurementPaymentExecution.voucherFileId",
      "SpotProcurementPaymentExecutionVoucher.fileId",
      "SpotProcurementPaymentInvoice.fileId",
      "SpotProcurementReceiptPhoto.originalFileId",
      "SpotProcurementReceiptPhoto.watermarkedFileId",
      "SpotProcurementRefund.voucherFileId",
      "UpwardContractAmountRevision.evidenceFileId",
      "WageApprovedSourceVersion.evidenceFileId"
    ]);
    expect(wageStatementBindingMigration).toContain(
      "('WageApprovedSourceVersion', 'evidenceFileId', TRUE)"
    );
    expect(wageStatementBindingMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "evidenceFileId" ON "WageApprovedSourceVersion"'
    );
    expect(interEntityRelationshipBindingMigration).toContain(
      "('InterEntityRelationshipEntry', 'evidenceFileId', FALSE)"
    );
    expect(payerAttestationBindingMigration).toContain(
      'DROP TRIGGER IF EXISTS jg_efb_inter_entity_relationship_evidence'
    );
    expect(payerAttestationBindingMigration).toContain(
      'DROP TRIGGER IF EXISTS jg_efb_inter_entity_relationship_authorization_evidence'
    );
    expect(payerAttestationBindingMigration).not.toContain(
      'CREATE TRIGGER jg_efb_inter_entity_relationship_evidence\n'
    );
    expect(payerAttestationBindingMigration).toContain(
      "('InterEntityRelationshipEntry', 'authorizationEvidenceFileId', FALSE)"
    );
    expect(payerAttestationBindingMigration).not.toContain(
      'CREATE TRIGGER jg_efb_inter_entity_relationship_authorization_evidence\n'
    );
    expect(currentBindingMigration).toContain(
      `"correctionType" = 'company_entity'`
    );
    expect(currentBindingMigration).toContain(
      'OR "schemaVersion" = 2'
    );
    expect(paymentExecutionBindingMigration).toContain(
      `WHEN "tableName" = 'PaymentExecution' AND "columnName" = 'voucherFileId' THEN TRUE`
    );
    expect(paymentExecutionBindingMigration).toContain(
      `jg_enforce_exclusive_file_business_binding('voucherFileId', 'true')`
    );
    expect(projectExpenseExecutionBindingMigration).toContain(
      `WHEN "tableName" = 'ProjectExpenseExecution' AND "columnName" = 'voucherFileId' THEN TRUE`
    );
    expect(projectExpenseExecutionBindingMigration).toContain(
      `jg_enforce_exclusive_file_business_binding('voucherFileId', 'true')`
    );
    expect(projectFinancingQuotaRequestBindingMigration).toContain(
      `WHEN "tableName" = 'ProjectFinancingQuota'`
    );
    expect(projectFinancingQuotaRequestBindingMigration).toContain(
      `AND "columnName" = 'attachmentFileId' THEN TRUE`
    );
    expect(projectFinancingQuotaRequestBindingMigration).toContain(
      "jg_efb_project_financing_quota_request_attachment"
    );
    expect(currentBindingMigration).toContain(
      "previous_is_exclusive BOOLEAN := TG_ARGV[1]::BOOLEAN"
    );
  });

  it("uses one global lock and removes the legacy per-file correction guards", () => {
    expect(migration.match(/pg_advisory_xact_lock\(190731, 13\)/gu)).toHaveLength(3);
    expect(migration).not.toContain("hashtextextended");
    expect(migration).toContain(
      'DROP FUNCTION IF EXISTS "guard_company_entity_correction_attachment"()'
    );
    expect(migration).toContain(
      'DROP FUNCTION IF EXISTS "guard_other_binding_from_company_entity_correction"()'
    );
    expect(migration).toContain("trigger.tgname LIKE 'jg_efb_%'");
    expect(migration).toContain(
      "'guard_other_binding_from_company_entity_correction'"
    );
    expect(migration).toContain(
      "JOIN pg_proc procedure ON procedure.oid = trigger.tgfoid"
    );
  });

  it("registers Canvas signature files with the existing guard before any new signatures are written", () => {
    expect(handwrittenSignatureBindingMigration).toContain("BEGIN;");
    expect(handwrittenSignatureBindingMigration.trim()).toMatch(/COMMIT;$/u);
    expect(handwrittenSignatureBindingMigration).toContain(
      "('HandwrittenSignatureVersion', 'fileId', FALSE)"
    );
    expect(handwrittenSignatureBindingMigration).toContain(
      'LOCK TABLE "HandwrittenSignatureVersion" IN SHARE ROW EXCLUSIVE MODE'
    );
    expect(handwrittenSignatureBindingMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "fileId" ON "HandwrittenSignatureVersion"'
    );
  });

  it("registers employee repayment and actual loan-disbursement vouchers before either workflow can write them", () => {
    expect(employeeLoanDisbursementBindingMigration).toContain("BEGIN;");
    expect(employeeLoanDisbursementBindingMigration.trim()).toMatch(/COMMIT;$/u);
    expect(employeeLoanDisbursementBindingMigration).toMatch(/\('EmployeeLoanRepayment'\s*,\s*'voucherFileId'\s*,\s*FALSE\)/u);
    expect(employeeLoanDisbursementBindingMigration).toMatch(/\('EmployeeProjectLoanEntry'\s*,\s*'voucherFileId'\s*,\s*FALSE\)/u);
    expect(employeeLoanDisbursementBindingMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "voucherFileId" ON "EmployeeProjectLoanEntry"'
    );
  });

  it("registers expense-claim attachments before the new reimbursement domain can bind them", () => {
    expect(expenseClaimAttachmentBindingMigration).toContain("BEGIN;");
    expect(expenseClaimAttachmentBindingMigration.trim()).toMatch(/COMMIT;$/u);
    expect(expenseClaimAttachmentBindingMigration).toMatch(/\('ExpenseClaimAttachment'\s*,\s*'fileId'\s*,\s*TRUE\)/u);
    expect(expenseClaimAttachmentBindingMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "fileId" ON "ExpenseClaimAttachment"'
    );
  });

  it("registers actual reimbursement-payment vouchers as exclusive facts before they can be written", () => {
    expect(expenseClaimPaymentExecutionBindingMigration).toContain("BEGIN;");
    expect(expenseClaimPaymentExecutionBindingMigration.trim()).toMatch(/COMMIT;$/u);
    expect(expenseClaimPaymentExecutionBindingMigration).toContain(
      "('ExpenseClaimPaymentExecution','voucherFileId',TRUE)"
    );
    expect(expenseClaimPaymentExecutionBindingMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "voucherFileId" ON "ExpenseClaimPaymentExecution"'
    );
  });

  it("keeps owner settlement vouchers within the central database binding guard", () => {
    expect(ownerSettlementVoucherBindingMigration).toContain("pg_advisory_xact_lock(190731, 13)");
    expect(ownerSettlementVoucherBindingMigration).toContain("('ProjectOwnerSettlementEntry', 'voucherFileId', FALSE)");
    expect(ownerSettlementVoucherBindingMigration).toContain('BEFORE INSERT ON public."ProjectOwnerSettlementEntry"');
    expect(ownerSettlementVoucherBindingMigration).toContain('jg_has_exclusive_file_business_binding(NEW."voucherFileId")');
    expect(ownerSettlementVoucherBindingMigration).toContain("jg_project_owner_settlement_voucher_bound(candidate_file_id)");
  });

  it("registers signed-change appendices and signed-settlement attachments as exclusive facts", () => {
    expect(signedSettlementBindingMigration).toContain("BEGIN;");
    expect(signedSettlementBindingMigration.trim()).toMatch(/COMMIT;$/u);
    expect(signedSettlementBindingMigration).toContain("pg_advisory_xact_lock(190731, 13)");
    expect(signedSettlementBindingMigration).toContain(
      "('ContractSignedChange', 'appendixFormalFileId', TRUE)"
    );
    expect(signedSettlementBindingMigration).toContain(
      "('SignedContractSettlementAttachment', 'fileId', TRUE)"
    );
    expect(signedSettlementBindingMigration).toContain("original_acl aclitem[]");
    expect(signedSettlementBindingMigration).toContain(
      "RENAME TO jg_file_business_binding_columns_before_signed_settlement"
    );
    expect(signedSettlementBindingMigration).toContain(
      "GRANT EXECUTE ON FUNCTION public.jg_file_business_binding_columns()"
    );
    expect(signedSettlementBindingMigration).toContain(
      'BEFORE INSERT OR UPDATE OF "appendixFormalFileId" ON public."ContractSignedChange"'
    );
    expect(signedSettlementBindingMigration).toContain(
      "EXECUTE FUNCTION public.jg_enforce_exclusive_file_business_binding(\n  'appendixFormalFileId',\n  'true'\n)"
    );
    expect(signedSettlementBindingMigration).toContain(
      "public.jg_require_contract_direct_upward_source_v2()"
    );
    expect(signedSettlementBindingMigration).toContain(
      "2a2b941651afd8763a7932f8ea110e845eb0851783ea86726b1da78ed20ded85"
    );
    // The signed-settlement attachment already enforces the same exclusive
    // binding from its own migration; this one must not stack a second trigger.
    expect(signedSettlementBindingMigration).not.toContain(
      'CREATE TRIGGER jg_efb_signed_settlement_attachment'
    );
  });

  it("locks all participants, checks existing conflicts, and rebuilds both trigger directions", () => {
    expect(migration.trim()).toMatch(/BEGIN;[\s\S]*COMMIT;$/u);
    expect(migration).toContain(
      "LOCK TABLE %I IN SHARE ROW EXCLUSIVE MODE"
    );
    expect(migration).toContain(
      "CREATE TEMP TABLE jg_unified_exclusive_file_candidates"
    );
    expect(migration).toContain("IF binding_count > 1 THEN");
    expect(migration).toContain(
      "jg_enforce_exclusive_file_business_binding"
    );
    expect(migration).toContain(
      "jg_enforce_file_replacement_exclusive_binding"
    );
    expect(migration).toContain(
      "BEFORE INSERT OR UPDATE OF \"attachmentFileId\", \"correctionType\""
    );
    expect(migration).toContain(
      'UPDATE OF "supersedesFileObjectId" ON "FileObject"'
    );
  });

  it("keeps archive evidence reuse visible in the manifest but outside collision ownership", () => {
    expect(migration).toContain(
      "('SpotProcurementPaymentArchiveFile', 'fileId', FALSE)"
    );
    expect(migration).toContain(
      `"tableName" = 'SpotProcurementPaymentArchiveFile'`
    );
    expect(migration).toContain(
      "FROM jg_file_business_collision_columns()"
    );
  });
});
