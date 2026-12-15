import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { webAdminRoutes } from "../../routes/route-records";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("资金账户三类历史与日常收款全屏工作页与规范守卫（#690）", () => {
  const fullScreenPages = [
    "./FundCashReturnFormPage.vue",
    "./FundCashReturnDetailPage.vue",
    "./FundAdvanceFormPage.vue",
    "./FundAdvanceDetailPage.vue",
    "./NonOperatingIncomeFormPage.vue",
    "./NonOperatingIncomeDetailPage.vue",
    "./PrincipalRepaymentBackfillFormPage.vue",
    "./PrincipalRepaymentBackfillDetailPage.vue"
  ];

  const listPanels = [
    "./FundProjectCashReturns.vue",
    "./FundAdvanceReceiptsPanel.vue",
    "./NonOperatingIncomesPanel.vue"
  ];

  it("三类收款的新建/修改/详情页全部采用全屏 JgActionPageShell，零抽屉且不含违禁词或密码落盘", () => {
    for (const file of fullScreenPages) {
      const source = read(file);
      expect(source).toContain("JgActionPageShell");
      expect(source).not.toMatch(/<t-drawer\b/i);
      expect(source).not.toMatch(/<Drawer\b/);
      expect(source).not.toContain("挂靠");
      expect(source).not.toContain("Forbidden");
      expect(source).not.toMatch(/\bsnapshot\b/i);
      expect(source).not.toMatch(/\bworkflow\b/i);
      expect(source).not.toContain("localStorage");
    }
  });

  it("三类收款列表页签全部采用单 DOM 响应式切换与 JgLedgerTable 完整展示（移除固定行高虚拟滚动裁切且零抽屉）", () => {
    for (const file of listPanels) {
      const source = read(file);
      expect(source).toContain("useCompactViewport");
      expect(source).toContain("v-else-if=\"!isCompact\"");
      expect(source).toContain("<JgLedgerTable");
      expect(source).toContain("useTablePreferences");
      expect(source).toContain("JgLedgerSummaryCell");
      expect(source).toContain("<JgBusinessRecordLink");
      expect(source).toContain("handlerName");
      expect(source).toContain("createdAt");
      expect(source).not.toContain("rowHeight: 60");
      expect(source).not.toContain("type: 'virtual'");
      expect(source).toContain("<JgInlineFileGallery");
      expect(source).toContain("openEvidencePreview");
      expect(source).toContain("toggleMobileEvidence");
      expect(source).not.toMatch(/<t-drawer\b/i);
      expect(source).not.toContain("挂靠");
    }
  });

  it("四类资金收款与本金补录详情页均已接入 JgInlineFileGallery 内联预览，替换旧纯下载按钮", () => {
    for (const file of [
      "./FundCashReturnDetailPage.vue",
      "./FundAdvanceDetailPage.vue",
      "./NonOperatingIncomeDetailPage.vue",
      "./PrincipalRepaymentBackfillDetailPage.vue"
    ]) {
      const source = read(file);
      expect(source, `${file} should mount JgInlineFileGallery`).toContain("<JgInlineFileGallery");
      expect(source, `${file} should map evidenceGalleryItems`).toContain("evidenceGalleryItems");
      expect(source, `${file} should remove legacy download-only button`).not.toContain(
        "下载：{{ detail.evidenceFile.originalName }}"
      );
    }
  });

  it("三类新建/重提页均复用 useFundAccountOpeningTreatment 三态防错，垫资页移除旧三态并启用历史禁选待核对与出资方联想", () => {
    for (const file of [
      "./FundCashReturnFormPage.vue",
      "./FundAdvanceFormPage.vue",
      "./NonOperatingIncomeFormPage.vue"
    ]) {
      expect(read(file)).toContain("useFundAccountOpeningTreatment");
    }

    const advanceForm = read("./FundAdvanceFormPage.vue");
    expect(advanceForm).toContain("disallowUnknownContributor");
    expect(advanceForm).toContain("t-auto-complete");
    expect(advanceForm).toContain("existingContributors");
    expect(advanceForm).not.toContain("historicalRepaymentStatus");
    expect(advanceForm).not.toContain("historicalRepaidYuan");

    const backfillForm = read("./PrincipalRepaymentBackfillFormPage.vue");
    expect(backfillForm).toContain("usePrincipalRepaymentOpeningTreatment");
    expect(backfillForm).toContain("t-auto-complete");
    expect(backfillForm).toContain("thirdPartyPayeeEnabled");
    expect(backfillForm).toContain("fetchPrincipalRepaymentContributorPreview");
    expect(backfillForm).toContain("external_channel");
    expect(backfillForm).toContain("confirmationPassword");
  });

  it("在 route-records.ts 静态注册全部资金收款及已归还本金补录全屏路由且带准确岗位守卫", () => {
    const children = webAdminRoutes.find(route => route.path === "/")?.children ?? [];
    const expectedWritePaths = [
      "资金账户/项目现金回流/新建",
      "资金账户/项目现金回流/:id/修改",
      "资金账户/垫资借款/新建",
      "资金账户/垫资借款/:id/修改",
      "资金账户/营业外收入/新建",
      "资金账户/营业外收入/:id/修改",
      "资金账户/已归还本金补录/新建",
      "资金账户/已归还本金补录/:id/修改"
    ];
    const expectedDetailPaths = [
      "资金账户/项目现金回流/:id",
      "资金账户/垫资借款/:id",
      "资金账户/营业外收入/:id",
      "资金账户/已归还本金补录/:id"
    ];

    for (const routePath of expectedWritePaths) {
      const match = children.find(route => route.path === routePath);
      expect(match, `missing route ${routePath}`).toBeDefined();
      expect(match?.meta?.requiredGlobalRoleKeys).toEqual([
        "comprehensive_director",
        "finance_staff",
        "finance_director"
      ]);
    }
    for (const routePath of expectedDetailPaths) {
      const match = children.find(route => route.path === routePath);
      expect(match, `missing route ${routePath}`).toBeDefined();
      expect(match?.meta?.requiredGlobalRoleKeys).toEqual(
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
    }
  });
});
