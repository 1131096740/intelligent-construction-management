import { describe, expect, it } from "vitest";
import {
  ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES,
  BANK_FEE_CATEGORIES,
  CANONICAL_CONTRACT_TYPE_KEYS,
  CLEARING_EVENT_TRANSITIONS,
  EMPLOYEE_LOAN_BORROWER_KINDS,
  LEGACY_APPROVAL_ACTION_ALIASES,
  NECESSARY_EXPENSE_RESERVE_TRANSITIONS,
  PROJECT_FUND_DISPUTE_TRANSITIONS,
  SENSITIVE_ACTION_ERROR_CODES,
  SETTLEMENT_PENDING_ARCHIVE_DB_VALUES,
  UPWARD_CONTRACT_TYPE_KEYS,
  buildContributorKey,
  buildEmployeeLoanBorrowerKey,
  buildOutboundLoanCounterpartyKey,
  canRunClearingEventAction,
  canRunNecessaryExpenseReserveAction,
  canRunProjectFundDisputeAction,
  canonicalContractTypeLabel,
  contractInvoiceTypeLabel,
  evaluateOutboundLoanOverdue,
  isAsyncDocumentJobSucceeded,
  isContractBillCustomColumn,
  isDirectPaymentContract,
  isPasswordFieldErrorCode,
  isReturnToPreviousAction,
  isSettlementPendingArchiveStatus,
  isSettlementRequiredContract,
  normalizeApprovalAction,
  normalizeAsyncDocumentJobStatus,
  normalizeContractTypeKey,
  normalizeContributorName,
  normalizeExternalLoanBorrowerName,
  normalizeSettlementStatus,
  normalizeTaxRatePercent,
  OPERATING_FACT_KINDS,
  OPERATING_SUBJECT_KINDS,
  planBankFeeSourceAllocations,
  planContractPaymentOutboundLoanOffsetSlices,
  PRIMARY_COST_CATEGORY_CODES,
  ROLE_KEYS,
  ROLE_LABELS,
  roleLabel,
  projectContributorRollingPrincipal,
  projectOutboundLoanRollingLedger
} from "./index";

describe("shared-domain public entry", () => {
  it("exports contract tax fact helpers used by production bundles", () => {
    expect(normalizeTaxRatePercent("13.00")).toBe("13");
    expect(contractInvoiceTypeLabel("vat_special")).toBe("增值税专用发票");
    expect(isContractBillCustomColumn("brand")).toBe(true);
  });

  it("exports project operating contracts from the public package entry", () => {
    expect(OPERATING_FACT_KINDS).toContain("owner_payment");
    expect(OPERATING_SUBJECT_KINDS).toContain("wage_external_creditor");
    expect(PRIMARY_COST_CATEGORY_CODES).toHaveLength(8);
  });

  it("exports contributor rolling principal helpers from the public package entry", () => {
    expect(normalizeContributorName("  张\u3000三  ")).toBe("张 三");
    expect(buildContributorKey({ contributorKind: "person", contributorName: "李\u3000四" })).toBe("person:李 四");
    expect(typeof projectContributorRollingPrincipal).toBe("function");
  });

  it("exports bank fee planner and categories from the public package entry", () => {
    expect(BANK_FEE_CATEGORIES).toContain("transfer_fee");
    const planned = planBankFeeSourceAllocations({
      entryMode: "standalone",
      feeCents: 1500n,
      availableBalanceYuan: "50.0000",
      sources: [
        {
          id: "b1",
          lineNo: 1,
          amountYuan: "50.0000",
          sourceStatus: "known",
          sourceName: "公司日常户",
          projectStatus: "company_daily",
          projectId: null
        }
      ]
    });
    expect(planned.allocations[0]?.amountYuan).toBe("15.0000");
  });

  it("exports outbound loan rolling ledger helpers from the public package entry", () => {
    expect(
      buildOutboundLoanCounterpartyKey({ borrowerKind: "person", borrowerName: "王\u3000五" })
    ).toBe("person:王 五");
    expect(typeof projectOutboundLoanRollingLedger).toBe("function");
    expect(typeof planContractPaymentOutboundLoanOffsetSlices).toBe("function");
    expect(
      evaluateOutboundLoanOverdue({
        expectedRepayOn: "2026-12-10",
        remainingPrincipalYuan: "100.0000",
        asOf: "2026-12-15"
      })
    ).toMatchObject({ isOverdue: true, overdueDays: 5 });
  });

  it("exports employee loan borrower helpers from the public package entry", () => {
    expect(EMPLOYEE_LOAN_BORROWER_KINDS).toEqual([
      "system_user",
      "external_person"
    ]);
    expect(normalizeExternalLoanBorrowerName("  王\u3000师傅  ")).toBe("王 师傅");
    expect(
      buildEmployeeLoanBorrowerKey({ externalName: "  王\u3000师傅  " })
    ).toEqual({
      borrowerKind: "external_person",
      borrowerKey: "external:王 师傅",
      normalizedName: "王 师傅"
    });
  });

  it("exports unified canonical contract-type helpers from the public package entry", () => {
    expect(CANONICAL_CONTRACT_TYPE_KEYS).toHaveLength(6);
    expect(UPWARD_CONTRACT_TYPE_KEYS).toHaveLength(5);
    expect(isDirectPaymentContract("other", "direct_payment")).toBe(true);
    expect(isSettlementRequiredContract("other", "settlement_required")).toBe(true);
    expect(normalizeContractTypeKey("general_settlement")).toBe("other");
    expect(canonicalContractTypeLabel("general_direct_payment")).toBe("直接付款合同");
  });

  it("exports canonical ROLE_LABELS and roleLabel from the public package entry", () => {
    expect(Object.keys(ROLE_LABELS)).toHaveLength(ROLE_KEYS.length);
    expect(roleLabel("engineering_foreman")).toBe("施工员");
    expect(roleLabel("engineering_tech")).toBe("技术负责人");
  });

  it("exports workflow transitions, vocabulary normalizers, and sensitive action error codes", () => {
    expect(PROJECT_FUND_DISPUTE_TRANSITIONS.withdraw.nextStatus).toBe("draft");
    expect(NECESSARY_EXPENSE_RESERVE_TRANSITIONS.abandon.nextStatus).toBe("abandoned");
    expect(CLEARING_EVENT_TRANSITIONS.reopen.nextStatus).toBe("draft");
    expect(typeof canRunProjectFundDisputeAction).toBe("function");
    expect(typeof canRunNecessaryExpenseReserveAction).toBe("function");
    expect(typeof canRunClearingEventAction).toBe("function");
    expect(LEGACY_APPROVAL_ACTION_ALIASES.reject_previous).toBe("return_to_previous");
    expect(normalizeApprovalAction("reject_previous")).toBe("return_to_previous");
    expect(isReturnToPreviousAction("return_to_previous")).toBe(true);
    expect(SETTLEMENT_PENDING_ARCHIVE_DB_VALUES).toContain("archive_pending");
    expect(normalizeSettlementStatus("archive_pending")).toBe("pending_archive_confirm");
    expect(isSettlementPendingArchiveStatus("archive_pending")).toBe(true);
    expect(ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES).toEqual(["succeeded", "success"]);
    expect(normalizeAsyncDocumentJobStatus("success")).toBe("succeeded");
    expect(isAsyncDocumentJobSucceeded("success")).toBe(true);
    expect(
      isPasswordFieldErrorCode(SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD)
    ).toBe(true);
  });
});
