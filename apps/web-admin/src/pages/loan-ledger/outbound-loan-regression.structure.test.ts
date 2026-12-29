import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const writeOffDetailSource = readFileSync(
  new URL("./OutboundLoanWriteOffDetailPage.vue", import.meta.url),
  "utf8"
);
const approvalPanelSource = readFileSync(
  new URL("./components/OutboundLoanApprovalPanel.vue", import.meta.url),
  "utf8"
);
const loanDetailSource = readFileSync(
  new URL("./OutboundLoanDetailPage.vue", import.meta.url),
  "utf8"
);

describe("outbound loan detail & approval regressions", () => {
  it("restores standalone approvalLogs audit card on OutboundLoanWriteOffDetailPage", () => {
    expect(writeOffDetailSource).toContain('v-if="detail.approvalLogs.length > 0"');
    expect(writeOffDetailSource).toContain('title="审批签批留痕记录"');
    expect(writeOffDetailSource).toContain("formatAction(log.action)");
    expect(writeOffDetailSource).toContain("formatRole(log.approvedRoleKey)");
    expect(writeOffDetailSource).toContain("outbound-loan-write-off-detail__logs");
  });

  it("uses JgSelfReviewConfirmDialog for self-review approval and isolates reject/return dialog drafts without closing before submit", () => {
    expect(approvalPanelSource).toContain("<JgSelfReviewConfirmDialog");
    expect(approvalPanelSource).not.toContain("<ApprovalSelfReviewFields");
    expect(approvalPanelSource).toContain("outbound-loan-self-review-hint");
    expect(approvalPanelSource).toContain("composeSelfReviewApproveReason");
    expect(approvalPanelSource).toContain("v-model=\"dialogReasonDraft\"");
    expect(approvalPanelSource).toContain("completeDecision");
    expect(approvalPanelSource).not.toContain("rejectDialogVisible.value = false;\n\n  emit(\"submit\"");
    expect(approvalPanelSource).not.toContain("returnToPreviousDialogVisible.value = false;\n\n  emit(\"submit\"");
    expect(approvalPanelSource).not.toContain("form.reason = ''; clearSecrets()");
  });

  it("isolates approvalError from actionError, avoids revision/updatedAt refreshKey pollution, and mounts viewport-aware JgMobileStickyActionBar on both loan approval detail pages", () => {
    for (const [label, source] of [
      ["OutboundLoanDetailPage", loanDetailSource],
      ["OutboundLoanWriteOffDetailPage", writeOffDetailSource]
    ] as const) {
      expect(source, `${label} should isolate approvalError`).toContain("const approvalError = ref(\"\");");
      expect(source, `${label} should pass approvalError to panel`).toContain(':error="approvalError"');
      expect(source, `${label} should wire clear-error`).toContain('@clear-error="clearApprovalError"');
      expect(source, `${label} should call completeDecision`).toContain('completeDecision("succeeded")');
      expect(source, `${label} should reload and reset on stolen`).toContain('completeDecision("stolen")');
      expect(source, `${label} should mount JgMobileStickyActionBar`).toContain("<JgMobileStickyActionBar");
      expect(source, `${label} should hide sticky bar via useElementInViewport`).toContain("useElementInViewport");
      expect(source, `${label} should pass hidden-by-target`).toContain(':hidden-by-target="approvalSectionInView"');
      expect(source, `${label} should scroll smoothly without keyboard focus`).toContain('scrollIntoView({ behavior: "smooth", block: "start" })');
    }
    expect(loanDetailSource).not.toContain("detail.value.revision}`");
    expect(writeOffDetailSource).not.toContain("detail.value.updatedAt}`");
  });

  it("clears actionError on close for evidence, voucher, and reverse dialogs", () => {
    expect(loanDetailSource).toContain(
      "@closed=\"() => { if (!evidenceDialogVisible) { actionError = ''; } }\""
    );
    expect(loanDetailSource).toContain(
      "@closed=\"() => { if (!voucherDialogVisible) { actionError = ''; } }\""
    );
    expect(loanDetailSource).toContain(
      "@closed=\"() => { if (!reverseDialogVisible) { reverseForm.reason = ''; reverseForm.confirmationPassword = ''; actionError = ''; } }\""
    );
  });

  it("unifies all 8 loan-ledger upload surfaces onto JgFileUploader with zero DurableFilePicker or popconfirm removal", () => {
    const loanUploadFiles = [
      "./OutboundLoanFormPage.vue",
      "./OutboundLoanBackfillFormPage.vue",
      "./OutboundLoanRepaymentFormPage.vue",
      "./LoanBilateralOffsetFormPage.vue",
      "./OutboundLoanWriteOffDetailPage.vue",
      "./components/OutboundLoanDisbursementPanel.vue",
      "./components/OutboundLoanWriteOffModal.vue",
      "./OutboundLoanDetailPage.vue"
    ];
    for (const rel of loanUploadFiles) {
      const src = readFileSync(new URL(rel, import.meta.url), "utf8");
      expect(src, `${rel} should use JgFileUploader`).toContain("<JgFileUploader");
      expect(src, `${rel} should not keep DurableFilePicker`).not.toContain("<DurableFilePicker");
      expect(src, `${rel} should not keep popconfirm on attachment removal`).not.toContain("确认移除该附件？");
    }
    // Detail supplement modals clean up uncommitted temporary files on close and confirm-lock explicitly
    expect(loanDetailSource).toContain("discardUnlinkedPrivateFileWithCapability");
    expect(loanDetailSource).toContain("确认提交锁定");
    const writeOffModalSource = readFileSync(
      new URL("./components/OutboundLoanWriteOffModal.vue", import.meta.url),
      "utf8"
    );
    expect(writeOffModalSource).toContain("discardUnlinkedPrivateFileWithCapability");
  });
});
