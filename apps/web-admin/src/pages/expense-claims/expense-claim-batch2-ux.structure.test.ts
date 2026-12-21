import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("第二批：费用报销单屏新建、台账修正、完整卡号复制与凭证下载", () => {
  it("新建费用页取消 4 步向导，改为单屏分段表单并支持报销明细自动加总与直接提交", () => {
    const createPage = read("./ExpenseClaimCreatePage.vue");
    expect(createPage).not.toContain("<t-steps");
    expect(createPage).toContain("无合同直接付款");
    expect(createPage).toContain("公司日常（无项目，3 岗多人审批）");
    expect(createPage).toContain("保存并提交审批");
    expect(createPage).toContain("submitExpenseClaimWithCapability");
    expect(createPage).toContain("申请合计金额（由明细自动汇总）");
  });

  it("费用明细编辑器使用北京时间默认发生日期，并提供移动端竖排卡片", () => {
    const editor = read("./components/ExpenseClaimLineEditor.vue");
    expect(editor).toContain("chinaDateOnly(new Date())");
    expect(editor).not.toContain("new Date().toISOString().slice(0, 10)");
    expect(editor).toContain("expense-claim-line-editor__mobile");
  });

  it("费用详情与付款页展示完整收款账号、一键复制、凭证与归档 PDF 下载，且退回暂支单允许放弃", () => {
    const detailPage = read("./ExpenseClaimDetailPage.vue");
    const nonLoanCard = read("./components/ExpenseClaimNonLoanFundsCard.vue");
    const loanPanel = read("./components/ExpenseClaimLoanFundsPanel.vue");

    expect(detailPage).not.toContain("尾号 ${detail.payeeBankAccountSnapshot");
    expect(detailPage).toContain("复制账号");
    expect(detailPage).toContain("copyBankAccount");
    expect(detailPage).toContain("downloadExpenseFileWithCapability");
    expect(detailPage).toContain('v-if="detail.canAbandonReturnedDraft"');
    expect(detailPage).not.toContain("detail.claimType !== 'loan' && detail.canAbandonReturnedDraft");
    expect(nonLoanCard).toContain("下载凭证");
    expect(nonLoanCard).toContain("下载归档 PDF");
    expect(loanPanel).toContain("下载凭证");
    expect(loanPanel).toContain("下载归档 PDF");
  });

  it("费用台账修正待付金额扣除已付金额，支持三类业务筛选并正确映射导出列，同时修复 API 导出兜底文案", () => {
    const workbench = read("./ExpenseClaimWorkbenchPage.vue");
    const api = read("../../api/expense-claim.api.ts");
    const routes = read("../../routes/route-records.ts");

    expect(workbench).toContain("BigInt(row.companyPayableAmountCents) - BigInt(row.fundedAmountCents)");
    expect(workbench).toContain("无合同直接付款");
    expect(workbench).toContain("EXPORT_COLUMN_KEY_MAP");
    expect(api).not.toContain("${fallback");
    expect(routes).toContain('redirect: "/费用与报销工作台?type=incidental_expense"');
  });

  it("Batch 4-D：费用新建支持拼音筛选与失焦校验，退回编辑支持一步保存并重提且消除岗位前缀误报代办", () => {
    const createPage = read("./ExpenseClaimCreatePage.vue");
    const detailPage = read("./ExpenseClaimDetailPage.vue");
    const spotWorkbench = read("../spot-procurement/SpotProcurementWorkbenchPage.vue");
    const generalWorkbench = read("../general-procurement/GeneralProcurementWorkbenchPage.vue");

    expect(createPage).toContain("createPinyinSelectFilter");
    expect(createPage).toContain("validateReasonOnBlur");
    expect(createPage).toContain("validatePaymentSubjectOnBlur");
    expect(createPage).toContain("validateCategoryOnBlur");

    expect(detailPage).toContain("保存并重新提交审批");
    expect(detailPage).toContain("isSameExpensePerson");
    expect(detailPage).not.toContain("PERSON_ROLE_PREFIX_RE");
    expect(detailPage).toContain("submitExpenseClaimWithCapability");

    expect(spotWorkbench).toContain("createPinyinSelectFilter");
    expect(spotWorkbench).toContain("保存并前往提交审批");
    expect(spotWorkbench).toContain("createProjectFieldError");

    expect(generalWorkbench).toContain("createPinyinSelectFilter");
  });
});
