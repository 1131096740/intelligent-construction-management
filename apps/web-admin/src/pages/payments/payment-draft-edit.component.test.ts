import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const detailPage = readFileSync(
  resolve(__dirname, "./PaymentDetailPage.vue"),
  "utf8"
);
const workbenchPage = readFileSync(
  resolve(__dirname, "./PaymentWorkbenchPage.vue"),
  "utf8"
);
const paymentApi = readFileSync(
  resolve(__dirname, "../../api/payment-core.api.ts"),
  "utf8"
);

describe("Wave 2: PaymentRequest draft full-field editing & save-before-submit UI", () => {
  it("exposes savePaymentRequestDraft PATCH /payments/:paymentId/draft and full-field RevisePaymentRequestPayload", () => {
    expect(paymentApi).toContain("export function savePaymentRequestDraft");
    expect(paymentApi).toContain("`/payments/${encodeURIComponent(paymentId)}/draft`");
    expect(paymentApi).toContain("sourceType?:");
    expect(paymentApi).toContain("projectId?:");
    expect(paymentApi).toContain("paymentSubjectType?:");
    expect(paymentApi).toContain("contractVersionId?:");
    expect(paymentApi).toContain("settlementId?:");
    expect(paymentApi).toContain("signedSettlementId?:");
    expect(paymentApi).toContain("affiliateContractFactId?:");
    expect(paymentApi).toContain("affiliateSettlementFactId?:");
  });

  it("PaymentDetailPage provides save draft, save & submit, and full-field editor link", () => {
    expect(detailPage).toContain("保存草稿");
    expect(detailPage).toContain("保存并提交审批");
    expect(detailPage).toContain("修改项目 / 合同 / 付款来源");
    expect(detailPage).toContain("savePaymentDraft");
    expect(detailPage).toContain("openFullPaymentDraftEditor");
    expect(detailPage).toContain("editPaymentId");
  });

  it("PaymentWorkbenchPage supports editPaymentId mode with TDesign confirmation dialog on binding switch", () => {
    expect(workbenchPage).toContain("editPaymentId");
    expect(workbenchPage).toContain("loadEditingPaymentContext");
    expect(workbenchPage).toContain("saveEditingPaymentDraft");
    expect(workbenchPage).toContain("bindingSwitchDialogVisible");
    expect(workbenchPage).toContain("确认切换付款绑定依据");
    expect(workbenchPage).toContain("切换项目、合同或付款来源将清空与原绑定冲突的结算、付款阶段或付款主体信息");
    expect(workbenchPage).toContain("保存草稿");
    expect(workbenchPage).toContain("保存并提交审批");
  });
});
