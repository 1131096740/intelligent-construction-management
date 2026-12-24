import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { webAdminRoutes } from "../../routes/route-records";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("已归还本金补录与出资方滚动待还本金（#786）前端结构守卫", () => {
  it("补录新建/修改页与详情页采用全屏 JgActionPageShell，零抽屉且严禁密码落盘 localStorage", () => {
    const formPage = read("./PrincipalRepaymentBackfillFormPage.vue");
    const detailPage = read("./PrincipalRepaymentBackfillDetailPage.vue");

    for (const source of [formPage, detailPage]) {
      expect(source).toContain("JgActionPageShell");
      expect(source).not.toMatch(/<t-drawer\b/i);
      expect(source).not.toMatch(/<Drawer\b/);
      expect(source).not.toContain("localStorage");
      expect(source).not.toContain("挂靠");
      expect(source).not.toContain("Forbidden");
      expect(source).not.toMatch(/\bsnapshot\b/i);
      expect(source).not.toMatch(/\bworkflow\b/i);
    }
  });

  it("补录表单页覆盖三态防错、外部渠道切换、出资方联想、滚动抵扣预览、第三方代收、来源分摊与密码二次确认", () => {
    const formPage = read("./PrincipalRepaymentBackfillFormPage.vue");

    expect(formPage).toContain("usePrincipalRepaymentOpeningTreatment");
    expect(formPage).toContain("external_channel");
    expect(formPage).toContain("externalChannelLabel");
    expect(formPage).toContain("t-auto-complete");
    expect(formPage).toContain("contributorNameSuggestions");
    expect(formPage).toContain("fetchPrincipalRepaymentContributorPreview");
    expect(formPage).toContain("newlyExcessYuan");
    expect(formPage).toContain("thirdPartyPayeeEnabled");
    expect(formPage).toContain("actualPayeeName");
    expect(formPage).toContain("thirdPartyPayeeBasis");
    expect(formPage).toContain("sourceAllocations");
    expect(formPage).toContain("confirmationPassword");
    expect(formPage).toContain("createSystemPrincipalBackfillWithCapability");
    expect(formPage).toContain("createExternalPrincipalBackfillWithCapability");
    expect(formPage).toContain("resubmitPrincipalBackfillWithCapability");
    expect(formPage).toContain("uploadSystemPrincipalBackfillEvidenceWithCapability");
    expect(formPage).toContain("uploadExternalPrincipalBackfillEvidenceWithCapability");
  });

  it("补录详情页具备复核确认（含扣余额密码与来源分摊）、退回、重提、作废放弃、冲销保护及私有凭证权限下载", () => {
    const detailPage = read("./PrincipalRepaymentBackfillDetailPage.vue");

    expect(detailPage).toContain("复核确认生效");
    expect(detailPage).toContain("退回修改");
    expect(detailPage).toContain("修改并重新提交");
    expect(detailPage).toContain("放弃退回单");
    expect(detailPage).toContain("冲销作废");
    expect(detailPage).toContain("reversalBlockedReason");
    expect(detailPage).toContain("confirmNeedsDeduction");
    expect(detailPage).toContain("getPrivateFileDownloadTicketCapability");
    expect(detailPage).toContain("downloadPrivateFileByTicket");
    expect(detailPage).toContain("<JgInlineFileGallery");
    expect(detailPage).toContain("evidenceGalleryItems");
    expect(detailPage).toContain("confirmPrincipalBackfillWithCapability");
    expect(detailPage).toContain("returnPrincipalBackfillWithCapability");
    expect(detailPage).toContain("cancelPrincipalBackfillWithCapability");
    expect(detailPage).toContain("reversePrincipalBackfillWithCapability");
  });

  it("待归还本金视图升级为出资方汇总卡片 + 补录入口 + 展开逐笔借入/补录/正式申请明细", () => {
    const principalReturns = read("./FundPrincipalReturns.vue");

    expect(principalReturns).toContain("contributorSummaries");
    expect(principalReturns).toContain("补录已归还本金");
    expect(principalReturns).toContain("/资金账户/已归还本金补录/新建");
    expect(principalReturns).toContain("超还/待核对差额");
    expect(principalReturns).toContain("当前净待还本金");
    expect(principalReturns).toContain("第三方代收");
    expect(principalReturns).toContain("expandedContributorKeys");
    expect(principalReturns).toContain("canBackfillRepayment");
  });

  it("垫资借款表单页移除旧历史归还三态、历史模式禁选待核对并接入出资方联想，详情页保持旧存量兼容只读展示", () => {
    const advanceForm = read("./FundAdvanceFormPage.vue");
    const advanceDetail = read("./FundAdvanceDetailPage.vue");

    expect(advanceForm).not.toContain("historicalRepaymentStatus");
    expect(advanceForm).not.toContain("historicalRepaidYuan");
    expect(advanceForm).toContain("const disallowUnknownContributor = computed(() => isHistoricalMode.value)");
    expect(advanceForm).toContain("t-auto-complete");
    expect(advanceForm).toContain("contributorNameSuggestions");
    expect(advanceDetail).toContain("hasLegacyHistoricalRepayment");
  });

  it("在 route-records.ts 静态注册全部 3 条已归还本金补录路由并设置准确岗位守卫", () => {
    const children = webAdminRoutes.find((route) => route.path === "/")?.children ?? [];
    const createRoute = children.find((route) => route.path === "资金账户/已归还本金补录/新建");
    const editRoute = children.find((route) => route.path === "资金账户/已归还本金补录/:id/修改");
    const detailRoute = children.find((route) => route.path === "资金账户/已归还本金补录/:id");

    expect(createRoute?.meta?.requiredGlobalRoleKeys).toEqual([
      "comprehensive_director",
      "finance_staff",
      "finance_director"
    ]);
    expect(editRoute?.meta?.requiredGlobalRoleKeys).toEqual([
      "comprehensive_director",
      "finance_staff",
      "finance_director"
    ]);
    expect(detailRoute?.meta?.requiredGlobalRoleKeys).toEqual(
      expect.arrayContaining([
        "comprehensive_director",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ])
    );
  });
});
