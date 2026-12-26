import { describe, expect, it } from "vitest";
import {
  ASYNC_DOCUMENT_JOB_STATUSES,
  ASYNC_DOCUMENT_JOB_STATUS_ALIASES,
  ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES,
  CONTRACT_VERSION_STATUSES,
  PAYMENT_REQUEST_STATUSES,
  SETTLEMENT_IN_APPROVAL_DB_VALUES,
  SETTLEMENT_IN_PROGRESS_STATUSES,
  SETTLEMENT_OCCUPANCY_STATUSES,
  SETTLEMENT_PENDING_ARCHIVE_DB_VALUES,
  SETTLEMENT_STATUSES,
  SETTLEMENT_STATUS_ALIASES,
  canCreatePaymentFromSettlementStatus,
  canCreateSettlementFromContractStatus,
  canUseCurrentContractApprovalForm,
  isAsyncDocumentJobStatus,
  isAsyncDocumentJobSucceeded,
  isSettlementInApprovalStatus,
  isSettlementPendingArchiveStatus,
  normalizeAsyncDocumentJobStatus,
  normalizeSettlementStatus
} from "./statuses";

describe("domain statuses", () => {
  it("keeps contract and settlement effectiveness explicit", () => {
    expect(CONTRACT_VERSION_STATUSES).toContain("effective");
    expect(SETTLEMENT_STATUSES).toContain("effective");
    expect(SETTLEMENT_STATUSES).toContain("pending_generation");
  });

  it("keeps payment approval separate from actual payment and includes abandoned", () => {
    expect(PAYMENT_REQUEST_STATUSES).toContain("approval_pending");
    expect(PAYMENT_REQUEST_STATUSES).toContain("approved_pending_payment");
    expect(PAYMENT_REQUEST_STATUSES).toContain("paid");
    expect(PAYMENT_REQUEST_STATUSES).toContain("withdrawn");
    expect(PAYMENT_REQUEST_STATUSES).toContain("abandoned");
  });

  it("reconciles settlement legacy status aliases while preserving DB read compatibility", () => {
    expect(SETTLEMENT_STATUS_ALIASES).toEqual({
      archive_pending: "pending_archive_confirm",
      in_approval: "approval_pending"
    });
    expect(SETTLEMENT_PENDING_ARCHIVE_DB_VALUES).toEqual([
      "pending_archive_confirm",
      "archive_pending"
    ]);
    expect(SETTLEMENT_IN_APPROVAL_DB_VALUES).toEqual([
      "approval_pending",
      "in_approval"
    ]);
    expect(normalizeSettlementStatus("archive_pending")).toBe("pending_archive_confirm");
    expect(normalizeSettlementStatus("pending_archive_confirm")).toBe("pending_archive_confirm");
    expect(normalizeSettlementStatus("in_approval")).toBe("approval_pending");
    expect(normalizeSettlementStatus("approval_pending")).toBe("approval_pending");
    expect(normalizeSettlementStatus("effective")).toBe("effective");
    expect(isSettlementPendingArchiveStatus("pending_archive_confirm")).toBe(true);
    expect(isSettlementPendingArchiveStatus("archive_pending")).toBe(true);
    expect(isSettlementPendingArchiveStatus("effective")).toBe(false);
    expect(isSettlementPendingArchiveStatus(null)).toBe(false);
    expect(isSettlementInApprovalStatus("approval_pending")).toBe(true);
    expect(isSettlementInApprovalStatus("in_approval")).toBe(true);
    expect(isSettlementInApprovalStatus("draft")).toBe(false);
    expect(isSettlementInApprovalStatus(undefined)).toBe(false);
  });

  it("canonicalizes async document job status while keeping legacy success read compatibility", () => {
    expect(ASYNC_DOCUMENT_JOB_STATUSES).toEqual([
      "queued",
      "processing",
      "succeeded",
      "failed",
      "stale"
    ]);
    expect(ASYNC_DOCUMENT_JOB_STATUS_ALIASES).toEqual({ success: "succeeded" });
    expect(ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES).toEqual(["succeeded", "success"]);
    expect(isAsyncDocumentJobStatus("succeeded")).toBe(true);
    expect(isAsyncDocumentJobStatus("success")).toBe(false);
    expect(normalizeAsyncDocumentJobStatus("success")).toBe("succeeded");
    expect(normalizeAsyncDocumentJobStatus("succeeded")).toBe("succeeded");
    expect(normalizeAsyncDocumentJobStatus("failed")).toBe("failed");
    expect(isAsyncDocumentJobSucceeded("succeeded")).toBe(true);
    expect(isAsyncDocumentJobSucceeded("success")).toBe(true);
    expect(isAsyncDocumentJobSucceeded("processing")).toBe(false);
    expect(isAsyncDocumentJobSucceeded(null)).toBe(false);
  });

  it("allows settlements only after the contract version is effective", () => {
    expect(canCreateSettlementFromContractStatus("effective")).toBe(true);
    expect(canCreateSettlementFromContractStatus("approved_pending_seal")).toBe(false);
    expect(canCreateSettlementFromContractStatus("pending_archive_confirm")).toBe(false);
  });

  it("exposes the current contract approval form only after the latest approval completes", () => {
    expect(canUseCurrentContractApprovalForm("draft")).toBe(false);
    expect(canUseCurrentContractApprovalForm("approval_rejected")).toBe(false);
    expect(canUseCurrentContractApprovalForm("in_approval")).toBe(false);
    expect(canUseCurrentContractApprovalForm("approved_pending_seal")).toBe(true);
    expect(canUseCurrentContractApprovalForm("sealed_pending_archive")).toBe(true);
    expect(canUseCurrentContractApprovalForm("effective")).toBe(true);
    expect(canUseCurrentContractApprovalForm("superseded")).toBe(true);
  });

  it("allows payment requests only after the settlement is effective", () => {
    expect(canCreatePaymentFromSettlementStatus("effective")).toBe(true);
    expect(canCreatePaymentFromSettlementStatus("partially_paid")).toBe(true);
    expect(canCreatePaymentFromSettlementStatus("withdrawn")).toBe(false);
    expect(canCreatePaymentFromSettlementStatus("approved_pending_archive")).toBe(false);
    expect(canCreatePaymentFromSettlementStatus("pending_archive_confirm")).toBe(false);
  });

  it("keeps every legacy in-flight and archived settlement status capacity-occupying", () => {
    expect(SETTLEMENT_OCCUPANCY_STATUSES).toEqual([
      "in_approval",
      "approval_pending",
      "pending_generation",
      "approved_pending_archive",
      "archive_pending",
      "pending_archive_confirm",
      "effective",
      "partially_paid",
      "paid"
    ]);
    expect(SETTLEMENT_OCCUPANCY_STATUSES).not.toContain("draft");
    expect(SETTLEMENT_OCCUPANCY_STATUSES).not.toContain("approval_rejected");
    expect(SETTLEMENT_OCCUPANCY_STATUSES).not.toContain("withdrawn");
  });

  it("separates one-at-a-time settlement processing from historical capacity occupancy", () => {
    expect(SETTLEMENT_IN_PROGRESS_STATUSES).toEqual([
      "draft",
      "in_approval",
      "approval_pending",
      "approval_rejected",
      "withdrawn",
      "pending_generation",
      "approved_pending_archive",
      "archive_pending",
      "pending_archive_confirm"
    ]);
    expect(SETTLEMENT_IN_PROGRESS_STATUSES).not.toContain("effective");
    expect(SETTLEMENT_IN_PROGRESS_STATUSES).not.toContain("partially_paid");
    expect(SETTLEMENT_IN_PROGRESS_STATUSES).not.toContain("paid");
    expect(SETTLEMENT_IN_PROGRESS_STATUSES).not.toContain("voided");
  });
});
