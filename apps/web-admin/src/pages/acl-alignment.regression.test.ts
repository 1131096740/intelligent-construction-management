import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readPage = (relPath: string) => readFileSync(new URL(relPath, import.meta.url), "utf8");

describe("ACL alignment and hardcoded canDownload removal regression checks", () => {
  it("gates ContractDetailPage document groups by server canReadVersionFiles/canDownload with CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS fallback", () => {
    const source = readPage("./contracts/ContractDetailPage.vue");
    expect(source).toContain("CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS");
    expect(source).toContain("canReadContractVersionFiles");
    expect(source).toContain("detail.canReadVersionFiles");
    expect(source).toContain("resolveContractFileCanDownload");
    expect(source).not.toContain('id: "contract-body", name: bodyName, source: "body", canDownload: canDownloadContractFilesByRole.value');
    expect(source).not.toMatch(/canDownload:\s*true/);
    expect(source).not.toMatch(/formalDocument\([^)]*,\s*true\s*\)/);
    expect(source).toContain("file.canDownload && file.previewType");

    const dualReview = readPage("./contracts/ContractSignedArchiveDualReviewSection.vue");
    expect(dualReview).toContain("canDownload: Boolean(file.canDownload)");
    expect(dualReview).not.toMatch(/canDownload:\s*true/);

    const gallery = readPage("../components/JgInlineFileGallery.vue");
    expect(gallery).toContain("showsHeaderDisabledReason");
  });

  it("passes blob prop to ContinuousPdfPreview in ContractDetailOverviewSection", () => {
    const section = readPage("./contracts/components/ContractDetailOverviewSection.vue");
    expect(section).toContain(':blob="documentPreview.blob"');
    expect(section).toContain("blob?: Blob | null;");
  });

  it("supports image/gif and octet-stream extension fallback in SimpleContractAttachments", () => {
    const source = readPage("./contracts/workbench/SimpleContractAttachments.vue");
    expect(source).toContain("jpeg|png|webp|gif");
    expect(source).toContain('normalizedType === "application/octet-stream"');
  });

  it("gates ExternalContractDetailPage gallery items with server canDownload preserved by normalizer and relies on bottom ApprovalProgressPanel for approval PDF", () => {
    const source = readPage("./contracts/ExternalContractDetailPage.vue");
    expect(source).toContain("EXTERNAL_CONTRACT_FILE_READ_ROLE_KEYS");
    expect(source).toContain("canReadExternalContractFiles");
    expect(source).toContain("resolveExternalFileCanDownload");
    expect(source).not.toContain("<ApprovalDocumentDownload");
    expect(source).toContain("<ApprovalProgressPanel");

    const normalizer = readPage("./contracts/external-contract-detail.normalize.ts");
    expect(normalizer).toContain("typeof raw.canDownload === \"boolean\"");
  });

  it("gates PaymentDetailPage parent plan PDF button by payment_plan.read and PaymentListPage export button", () => {
    const detail = readPage("./payments/PaymentDetailPage.vue");
    expect(detail).toContain('canPerform("payment_plan.read"');
    expect(detail).toContain('v-if="canReadPaymentPlan"');
    expect(detail).toContain("if (!planId || !canReadPaymentPlan.value) return;");

    const list = readPage("./payments/PaymentListPage.vue");
    expect(list).toContain("canExportContractSettlementLedger");
    expect(list).toContain(':can-export-ledger="canExportLedger"');

    const fullPaymentLedger = readPage("./payments/components/FullPaymentLedgerPanel.vue");
    expect(fullPaymentLedger).toContain('v-if="canExportLedger"');

    const paymentWorkbench = readPage("./payments/PaymentWorkbenchListPage.vue");
    expect(paymentWorkbench).toContain("const canExportLedger = computed(() => canOpenPaymentLedger.value);");

    const basis = readPage("./payments/SignedSettlementPaymentBasisPanel.vue");
    expect(basis).toContain("CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS");
    expect(basis).toContain("MATERIAL_MECHANICAL_CONTRACT_TYPES");
    expect(basis).toContain("SUBCONTRACT_CONTRACT_TYPES");
    expect(basis).toContain("canReadContractAttachments");
    expect(basis).toContain("canDownload: canRead");
    expect(basis).not.toMatch(/canDownload:\s*true/);

    const routes = readPage("../routes/route-records.ts");
    expect(routes).toContain("requiredRoleKeys: CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS");
  });

  it("allows server canDownload and active approval participants on OutboundLoan, WriteOff, and CompanyTransfer detail pages without hardcoded canDownload: true", () => {
    const loan = readPage("./loan-ledger/OutboundLoanDetailPage.vue");
    expect(loan).toContain("typeof file.canDownload === \"boolean\"");
    expect(loan).toContain("row.canApprove || (row.approvalDuties?.length ?? 0) > 0");

    const writeOff = readPage("./loan-ledger/OutboundLoanWriteOffDetailPage.vue");
    expect(writeOff).toContain("typeof file.canDownload === \"boolean\"");
    expect(writeOff).toContain("row.canApprove || (row.approvalDuties?.length ?? 0) > 0");

    const transfer = readPage("./fund-movements/CompanyTransferPage.vue");
    expect(transfer).toContain("Boolean(data.value?.canReadEvidence)");
    expect(transfer).toContain("canReadTransferRowFile");
    expect(transfer).not.toMatch(/canDownload:\s*true/);
  });

  it("removes hardcoded canDownload: true from funds, loan-ledger, and transfer detail pages", () => {
    const pages = [
      "./funds/OfflinePaidBackfillDetailPage.vue",
      "./funds/BankFeeDetailPage.vue",
      "./funds/CompanyPoolReceiptDetailPage.vue",
      "./funds/FundAdvanceDetailPage.vue",
      "./funds/FundAdvanceReceiptsPanel.vue",
      "./funds/FundCashReturnDetailPage.vue",
      "./funds/FundProjectCashReturns.vue",
      "./funds/NonOperatingIncomeDetailPage.vue",
      "./funds/NonOperatingIncomesPanel.vue",
      "./funds/PrincipalRepaymentBackfillDetailPage.vue",
      "./fund-movements/CompanyTransferPage.vue",
      "./contracts/ContractLegacyDebtOffsetDetailPage.vue",
      "./loan-ledger/OutboundLoanBackfillDetailPage.vue",
      "./loan-ledger/OutboundLoanRepaymentDetailPage.vue",
      "./loan-ledger/LoanBilateralOffsetDetailPage.vue",
      "./loan-ledger/OutboundLoanDetailPage.vue",
      "./loan-ledger/OutboundLoanWriteOffDetailPage.vue",
      "./general-procurement/GeneralProcurementDetailPage.vue",
      "./expense-claims/components/LinkedProcurementsSummaryCard.vue",
      "./expense-claims/ExpenseClaimCreatePage.vue",
      "../components/MergedReimbursementNoticeCard.vue"
    ];
    for (const rel of pages) {
      expect(readPage(rel), `${rel} 不应硬编码 canDownload: true`).not.toMatch(/canDownload:\s*true/);
    }
  });
});
