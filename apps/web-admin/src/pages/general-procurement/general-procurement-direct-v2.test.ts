import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("Batch 1 综合采购直连付款、办结与报销关联守卫", () => {
  it("综合采购详情页支持项目与公司日常直连付款、员工垫付报销、手动办结，并移除实际采购批次与密码下载弹窗", () => {
    const detail = read("./GeneralProcurementDetailPage.vue");
    const workbench = read("./GeneralProcurementWorkbenchPage.vue");
    const api = read("../../api/general-procurement.api.ts");

    expect(detail).toContain("openPayment");
    expect(detail).toContain("直接提交付款审批");
    expect(detail).toContain("员工垫付报销");
    expect(detail).toContain("标记采购办结");
    expect(detail).toContain("closeProcurement");
    expect(detail).toContain("downloadPrivateFileByTicketWithCapability");
    expect(detail).not.toContain("ActualPurchaseBatchPanel");
    expect(detail).not.toContain("downloadPassword");

    expect(workbench).toContain("company_daily");
    expect(workbench).toContain("closed");
    expect(workbench).toContain("已办结");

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
