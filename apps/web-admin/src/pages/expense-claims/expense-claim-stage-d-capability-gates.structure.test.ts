import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

const detailPage = read("./ExpenseClaimDetailPage.vue");
const createPage = read("./ExpenseClaimCreatePage.vue");
const workbenchPage = read("./ExpenseClaimWorkbenchPage.vue");
const expenseClaimApi = read("../../api/expense-claim.api.ts");

describe("expense claim stage D capability gates", () => {
  it("exposes claim and business-domain upload APIs", () => {
    for (const apiName of [
      "fetchExpenseClaimActionCapability",
      "uploadExpenseClaimDraftAttachmentFile",
      "uploadExpenseClaimAppendAttachmentFile",
      "uploadExpenseClaimPaymentVoucherFile",
    ]) {
      expect(expenseClaimApi).toContain(`function ${apiName}(`);
    }
  });

  it("rechecks create capability immediately before creating a claim", () => {
    expect(createPage).toContain("async function createExpenseClaimWithCapability(");
    expect(createPage).toContain('"create_expense_claim"');
    expect(createPage).toContain("fetchExpenseClaimCreateOptions");
  });

  it("uses dedicated full-screen route pages with zero business drawers and keeps fact witness hidden on create", () => {
    for (const source of [createPage, detailPage, workbenchPage]) {
      expect(source).not.toMatch(/<t-drawer\b/i);
      expect(source).not.toMatch(/<Drawer\b/);
    }
    expect(createPage).toContain("JgActionPageShell");
    expect(detailPage).toContain("JgActionPageShell");
    expect(createPage).toContain("showEditFactWitnessField");
    expect(createPage).toContain('v-if="showEditFactWitnessField"');
    expect(detailPage).toContain("v-if=\"detail.factWitnessNameSnapshot\"");
    expect(createPage).toContain("onBeforeRouteLeave");
    expect(detailPage).toContain("onBeforeRouteLeave");
  });

  it.each([
    ["submit_expense_claim", "submitExpenseClaimWithCapability"],
    ["review_expense_claim", "reviewExpenseClaimWithCapability"],
    ["attach_expense_claim_attachment", "attachExpenseClaimAttachmentWithCapability"],
    ["append_expense_claim_attachment", "appendExpenseClaimAttachmentWithCapability"],
    ["remove_expense_claim_attachment", "removeExpenseClaimAttachmentWithCapability"],
    ["adjust_expense_claim_payment_subject", "adjustExpenseClaimPaymentSubjectWithCapability"],
    ["record_expense_claim_payment", "recordExpenseClaimPaymentWithCapability"],
    ["generate_expense_claim_final_payment_pdf", "generateExpenseClaimFinalPaymentPdfWithCapability"],
    ["abandon_expense_claim", "abandonExpenseClaimWithCapability"],
  ])("rechecks the fresh %s action before mutation", (action, helper) => {
    expect(detailPage).toContain(`async function ${helper}(`);
    expect(detailPage).toContain(`"${action}"`);
    expect(detailPage).toContain("fetchExpenseClaimActionCapability");
  });

  it("exposes completed and ended view tabs on workbench and abandon dialog on detail", () => {
    expect(workbenchPage).toContain('{ label: "已完成", value: "completed" }');
    expect(workbenchPage).toContain('{ label: "已放弃", value: "ended" }');
    expect(detailPage).toContain("放弃费用申请（移出主台账）");
    expect(expenseClaimApi).toContain("export async function abandonExpenseClaim(");
  });

  it.each([
    ["attach_expense_claim_attachment", "uploadExpenseClaimDraftAttachmentWithCapability"],
    ["append_expense_claim_attachment", "uploadExpenseClaimAppendAttachmentWithCapability"],
    ["record_expense_claim_payment", "uploadExpenseClaimPaymentVoucherWithCapability"],
  ])("authorizes %s before storing its business file", (action, helper) => {
    expect(detailPage).toContain(`async function ${helper}(`);
    expect(detailPage).toContain(`"${action}"`);
  });

  it("does not use the generic authenticated-only upload wrapper", () => {
    expect(detailPage).not.toContain("uploadPrivateFile");
  });

  it("gates the header create button by canCreateExpenseClaim and removes dead offline cache-key state", () => {
    expect(workbenchPage).toMatch(
      /<JgBusinessRecordLink\s+v-if="canCreateExpenseClaim"\s+:to="createClaimLocation"[\s\S]*?label="新建费用申请"/
    );
    expect(workbenchPage).not.toContain("offlineLoadedCacheKey");
    expect(workbenchPage).not.toContain("buildOfflineFetchCacheKey");
  });
});
