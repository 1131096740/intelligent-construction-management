import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readPage = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("零星费用既有 Web 入口", () => {
  it("独立新建页提供零星费用和四个既有分类", () => {
    const source = readPage("./ExpenseClaimCreatePage.vue");

    expect(source).toContain('<t-radio value="incidental_expense">');
    expect(source).toContain("零星费用");
    expect(source).toContain('field.key === "incidentalExpenseCategory"');
    expect(source).toContain(":options=\"incidentalExpenseCategoryOptions\"");
    expect(source).toContain('incidentalExpenseCategory: form.claimType === "incidental_expense" && form.incidentalExpenseCategory ? form.incidentalExpenseCategory : undefined');
  });

  it("详情把零星费用与费用报销分开显示", () => {
    const source = readPage("./ExpenseClaimDetailPage.vue");

    expect(source).toContain('incidental_expense: "零星费用"');
    expect(source).toContain("<dt>零星费用分类</dt>");
    expect(source).toContain("incidentalExpenseCategoryLabel(detail.incidentalExpenseCategory)");
  });

  it("零星费用登记付款统一通过已登记资金账户办理，移除旧项目收款池开关并在空下拉时说明原因", () => {
    const source = readPage("./ExpenseClaimDetailPage.vue");
    const formSource = readPage("./components/ExpenseClaimPaymentExecutionForm.vue");

    expect(source).not.toContain("registeredFundingMode");
    expect(source).not.toContain("canToggleRegisteredFunding");
    expect(formSource).not.toContain("canToggleRegisteredFunding");
    expect(source).toContain("emptyFundingAccountsHint");
  });
});
