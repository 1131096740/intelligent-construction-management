import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("Batch 1 & #680 综合采购直连付款、新旧对齐、办结与报销关联守卫", () => {
  it("综合采购详情页与付款弹窗对齐新旧单据、隔离弹窗报错并支持多附件与收款方式联动", () => {
    const detail = read("./GeneralProcurementDetailPage.vue");
    const paymentDialog = read("./components/GeneralProcurementPaymentDialog.vue");
    const workbench = read("./GeneralProcurementWorkbenchPage.vue");
    const api = read("../../api/general-procurement.api.ts");

    expect(detail).toContain("openPayment");
    expect(detail).toContain("GeneralProcurementPaymentDialog");
    expect(detail).toContain("原申请金额（参考）");
    expect(detail).toContain('v-if="detail.canAdvanceReimburse"');
    expect(detail).toContain('v-if="detail.canClose"');
    expect(detail).toContain("员工垫付报销");
    expect(detail).toContain("标记采购完成");
    expect(detail).toContain("closeProcurement");
    expect(detail).toContain("downloadPrivateFileByTicketWithCapability");
    expect(detail).not.toContain("ActualPurchaseBatchPanel");
    expect(detail).not.toContain("downloadPassword");
    expect(detail).not.toContain("还可申请");
    expect(detail).not.toContain("availableAmountCents");

    expect(paymentDialog).toContain("直接提交付款审批");
    expect(paymentDialog).toContain("保存为草稿");
    expect(paymentDialog).toContain("<template #footer>");
    expect(paymentDialog).not.toContain("max-height: min(65vh, 520px)");
    expect(paymentDialog).not.toContain("overflow-y: auto");
    expect(paymentDialog).toContain("flex-direction: column-reverse");
    expect(paymentDialog).toContain("dialogError");
    expect(paymentDialog).toContain("SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY");
    expect(paymentDialog).toContain("createExpenseClaimWithCapability");
    expect(paymentDialog).toContain("uploadExpenseClaimPreCreateAttachmentWithCapability");
    expect(paymentDialog).toContain("attachExpenseClaimAttachmentWithCapability");
    expect(paymentDialog).toContain("submitExpenseClaimWithCapability");
    expect(paymentDialog).toContain("银行转账");
    expect(paymentDialog).toContain("微信收款");
    expect(paymentDialog).toContain("支付宝收款");
    expect(paymentDialog).toContain("现金收款");
    expect(paymentDialog).not.toContain("还可申请");

    expect(workbench).toContain("company_daily");
    expect(workbench).toContain("closed");
    expect(workbench).toContain("已完成");

    expect(api).toContain("export const closeProcurement");
    expect(api).not.toContain('"${fallback}"');
  });

  it("费用报销新建与详情页支持直接关联已审批通过的综合采购单与零星采购单", () => {
    const createPage = read("../expense-claims/ExpenseClaimCreatePage.vue");
    const detailPage = read("../expense-claims/ExpenseClaimDetailPage.vue");
    const api = read("../../api/expense-claim.api.ts");

    expect(api).toContain("fetchExpenseClaimSelectableProcurements");
    expect(api).toContain("spotProcurementId");
    expect(createPage).toContain("fetchExpenseClaimSelectableProcurements");
    expect(createPage).toContain("spotProcurementId");
    expect(createPage).toContain("generalProcurementId");
    expect(detailPage).toContain("spotProcurement");
    expect(detailPage).toContain("generalProcurement");
  });
});
