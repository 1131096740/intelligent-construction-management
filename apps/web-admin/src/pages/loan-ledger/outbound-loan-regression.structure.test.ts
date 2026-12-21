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

  it("clears confirmationPassword and localError when reject dialog closes", () => {
    expect(approvalPanelSource).toContain(
      "@closed=\"() => { if (!rejectDialogVisible) { form.reason = ''; clearSecrets(); localError = ''; } }\""
    );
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
});
