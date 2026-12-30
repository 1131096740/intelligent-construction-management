import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readPage = (relPath: string) => readFileSync(new URL(relPath, import.meta.url), "utf8");

describe("ACL alignment and hardcoded canDownload removal regression checks", () => {
  it("gates ContractDetailPage document groups and preview loading by CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS", () => {
    const source = readPage("./contracts/ContractDetailPage.vue");
    expect(source).toContain("CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS");
    expect(source).toContain("resolveContractFileCanDownload");
    expect(source).not.toMatch(/canDownload:\s*true/);
    expect(source).not.toMatch(/formalDocument\([^)]*,\s*true\s*\)/);
    expect(source).toContain("file.canDownload && file.previewType");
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

  it("gates ExternalContractDetailPage gallery items and relies on bottom ApprovalProgressPanel for approval PDF", () => {
    const source = readPage("./contracts/ExternalContractDetailPage.vue");
    expect(source).toContain("EXTERNAL_CONTRACT_FILE_READ_ROLE_KEYS");
    expect(source).toContain("canReadExternalContractFiles");
    expect(source).not.toContain("<ApprovalDocumentDownload");
    expect(source).toContain("<ApprovalProgressPanel");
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
    expect(basis).toContain("canDownload: canRead");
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
