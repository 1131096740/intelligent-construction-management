import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { webAdminRoutes } from "../../routes/route-records";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("线下已审批已付款补录（Issue #635）前端结构与规范守卫", () => {
  it("补录新建页与详情页采用全屏工作页 JgActionPageShell，严禁使用抽屉组件", () => {
    const createPage = read("./OfflinePaidBackfillCreatePage.vue");
    const detailPage = read("./OfflinePaidBackfillDetailPage.vue");

    for (const source of [createPage, detailPage]) {
      expect(source).toContain("JgActionPageShell");
      expect(source).not.toMatch(/<t-drawer\b/i);
      expect(source).not.toMatch(/<Drawer\b/);
    }
  });

  it("补录新建页覆盖无合同四类业务、员工暂支三种冲抵状态、合并凭据开关、同日提醒与公共现金密码二次确认", () => {
    const createPage = read("./OfflinePaidBackfillCreatePage.vue");

    expect(createPage).toContain('value: "expense_reimbursement"');
    expect(createPage).toContain('value: "incidental_expense"');
    expect(createPage).toContain('value: "spot_procurement_payment"');
    expect(createPage).toContain('value: "employee_loan"');

    expect(createPage).toContain('value: "none"');
    expect(createPage).toContain('value: "partial"');
    expect(createPage).toContain('value: "full"');

    expect(createPage).toContain("combinedApprovalAndPaymentProof");
    expect(createPage).toContain("签批与付款/领款在同一张单据上");
    expect(createPage).toContain("isSameDayAsOpening");
    expect(createPage).toContain("post_opening_deduct");
    expect(createPage).toContain("included_in_opening");
    expect(createPage).toContain("form.confirmationPassword");
    expect(createPage).toContain("最近余额核对日");
    expect(createPage).toContain("暂支余款退回");
    expect(createPage).toContain("不填则默认沿用业务摘要");
  });

  it("补录详情页具备财务主管复核、退回修改、重新提交、冲销作废及私有凭据权限下载", () => {
    const detailPage = read("./OfflinePaidBackfillDetailPage.vue");

    expect(detailPage).toContain("线下补录");
    expect(detailPage).toContain("复核确认生效");
    expect(detailPage).toContain("退回修改");
    expect(detailPage).toContain("修改并重新提交");
    expect(detailPage).toContain("冲销作废");
    expect(detailPage).toContain("getPrivateFileDownloadTicketCapability");
    expect(detailPage).toContain("downloadPrivateFileByTicket");
    expect(detailPage).toContain("<JgInlineFileGallery");
    expect(detailPage).toContain("proofGalleryItems");
    expect(detailPage).toContain("approvalProofFile");
    expect(detailPage).toContain("paymentVoucherFile");
    expect(detailPage).toContain("invoiceFile");
    expect(detailPage).toContain("repaymentVoucherFile");
  });

  it("在「资金账户」与「费用与报销工作台」双入口挂接同源全屏补录页，并在工作台同源展示带线下补录标签的单据", () => {
    const fundAccountsPage = read("./FundAccountsPage.vue");
    const expenseWorkbench = read("../expense-claims/ExpenseClaimWorkbenchPage.vue");

    expect(fundAccountsPage).toContain("补录线下已付单据");
    expect(fundAccountsPage).toContain('path: "/线下已付补录/新建"');

    expect(expenseWorkbench).toContain("补录线下已付单据");
    expect(expenseWorkbench).toContain('"/线下已付补录/新建"');
    expect(expenseWorkbench).toContain("fetchOfflinePaidBackfills");
    expect(expenseWorkbench).toContain("线下补录");
    expect(expenseWorkbench).toContain("/线下已付补录/");
  });

  it("注册完整线下补录新建、修改与详情路由且带明确全局岗位守卫", () => {
    const children = webAdminRoutes.find(route => route.path === "/")?.children ?? [];
    const createRoute = children.find(route => route.path === "线下已付补录/新建");
    const editRoute = children.find(route => route.path === "线下已付补录/:id/修改");
    const detailRoute = children.find(route => route.path === "线下已付补录/:id");

    expect(createRoute?.meta?.requiredRoleKeys).toBeUndefined();
    expect(editRoute?.meta?.requiredRoleKeys).toBeUndefined();
    expect(detailRoute?.meta?.requiredRoleKeys).toBeUndefined();
    expect(createRoute?.meta?.requiredGlobalRoleKeys).toEqual(["comprehensive_director", "finance_staff", "finance_director"]);
    expect(editRoute?.meta?.requiredGlobalRoleKeys).toEqual(["comprehensive_director", "finance_staff", "finance_director"]);
    expect(detailRoute?.meta?.requiredGlobalRoleKeys).toEqual(expect.arrayContaining([
      "comprehensive_director",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "chairman",
      "general_manager",
      "deputy_general_manager"
    ]));
  });
});
