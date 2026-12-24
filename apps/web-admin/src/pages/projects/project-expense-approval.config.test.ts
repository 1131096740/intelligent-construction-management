import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  canBeginProjectExpenseReview,
  projectExpenseApprovedAmountCents,
  submitConfirmedProjectExpenseReview
} from "./project-expense-approval.config";

const detailPageSource = readFileSync(
  fileURLToPath(new URL("./ProjectExpenseApprovalDetailPage.vue", import.meta.url)),
  "utf8"
);

describe("project expense approval interaction", () => {
  it("does not submit when the user cancels the sensitive confirmation", async () => {
    const confirm = vi.fn().mockReturnValue(false);
    const submit = vi.fn();

    await expect(
      submitConfirmedProjectExpenseReview({ decision: "approve", confirm, submit })
    ).resolves.toBe(false);

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it("submits exactly once after confirmation", async () => {
    const confirm = vi.fn().mockReturnValue(true);
    const submit = vi.fn().mockResolvedValue(undefined);

    await expect(
      submitConfirmedProjectExpenseReview({ decision: "reject", confirm, submit })
    ).resolves.toBe(true);

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("blocks programmatic concurrent review while another review is busy", () => {
    expect(canBeginProjectExpenseReview("")).toBe(true);
    expect(canBeginProjectExpenseReview("approve")).toBe(false);
    expect(canBeginProjectExpenseReview("reject")).toBe(false);
  });

  it("only sends a positive approved amount from the final node", () => {
    expect(projectExpenseApprovedAmountCents(false, "approve", "12.34")).toBeUndefined();
    expect(projectExpenseApprovedAmountCents(true, "reject", "12.34")).toBeUndefined();
    expect(projectExpenseApprovedAmountCents(true, "approve", "")).toBeUndefined();
    expect(projectExpenseApprovedAmountCents(true, "approve", "12.34")).toBe("1234");
  });

  it.each(["0", "0.00", "-1", "abc", "1.234"])(
    "rejects an invalid final approved amount: %s",
    (value) => {
      expect(() => projectExpenseApprovedAmountCents(true, "approve", value)).toThrow(
        "批准金额必须是大于 0 的数字，最多保留两位小数"
      );
    }
  );

  it("isolates the server-authorized withdrawal from the independent void action", () => {
    expect(detailPageSource).not.toContain("<BusinessDraftAction");
    expect(detailPageSource).not.toContain("<BusinessActionPanel");
    expect(detailPageSource).toContain("<ApprovalWithdrawDialog");
    expect(detailPageSource).toContain(
      '@confirm="confirmProjectExpenseWithdrawal"'
    );
    expect(detailPageSource).toContain(
      "projectExpenseWithdrawalActionEnabled('withdraw')"
    );
    expect(detailPageSource).toContain(
      "撤回后本次申请占用的融资/资金额度将立即释放。"
    );
    expect(detailPageSource).toContain("updateProjectExpenseDraft");
    expect(detailPageSource).toContain("resubmitProjectExpenseDraft");
    expect(detailPageSource).toContain("abandonProjectExpenseDraft");
    expect(detailPageSource).toContain("voidActionEnabled");
    expect(detailPageSource).toContain("confirmVoidProjectExpense");
    expect(detailPageSource).toContain("shallowRef");
    expect(detailPageSource).toContain("structuredClone(serverDetail)");
    expect(detailPageSource).toContain("prepareProjectExpenseWithdrawalAction");
    expect(detailPageSource).toContain("executeProjectExpenseWithdrawalAction");
    expect(detailPageSource).toContain('action: "withdraw"');
    expect(detailPageSource).toContain("voidProjectExpenseRequest");
    expect(detailPageSource).toContain("return_to_previous");
    expect(detailPageSource).not.toContain("withdrawProjectExpenseApproval");
    expect(detailPageSource).not.toContain("canWithdrawProjectExpense");
    expect(detailPageSource).not.toContain("canVoidProjectExpense");
  });

  it("binds project expense execution to the raw detail capability and governed upload helper", () => {
    expect(detailPageSource).toContain("record_execution");
    expect(detailPageSource).toContain("executionContext");
    expect(detailPageSource).toContain("recordProjectExpenseExecutionWithUpload");
    expect(detailPageSource).toContain("createProjectExpenseExecutionRecordAttemptState");
    expect(detailPageSource).toContain('@confirm="confirmProjectExpenseExecution"');
    expect(detailPageSource).toContain("<t-upload");
    expect(detailPageSource).toContain("CORE_ARCHIVE_UPLOAD_POLICY");
    expect(detailPageSource).not.toContain("recordProjectExpenseExecution(");
    expect(detailPageSource).not.toContain("fetch(");
  });
});
