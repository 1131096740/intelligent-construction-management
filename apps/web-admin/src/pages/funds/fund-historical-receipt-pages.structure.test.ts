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
    "./NonOperatingIncomeDetailPage.vue"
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

  it("三类收款列表页签全部采用单 DOM 响应式切换与虚拟滚动且零抽屉", () => {
    for (const file of listPanels) {
      const source = read(file);
      expect(source).toContain("useCompactViewport");
      expect(source).toContain("v-else-if=\"!isCompact\"");
      expect(source).toContain("type: 'virtual'");
      expect(source).not.toMatch(/<t-drawer\b/i);
      expect(source).not.toContain("挂靠");
    }
  });

  it("三类新建/重提页均复用 useFundAccountOpeningTreatment 三态防错，且垫资页覆盖历史归还 3 态与禁止未还选待核对", () => {
    for (const file of [
      "./FundCashReturnFormPage.vue",
      "./FundAdvanceFormPage.vue",
      "./NonOperatingIncomeFormPage.vue"
    ]) {
      expect(read(file)).toContain("useFundAccountOpeningTreatment");
    }

    const advanceForm = read("./FundAdvanceFormPage.vue");
    expect(advanceForm).toContain("disallowUnknownContributor");
    expect(advanceForm).toContain('value: "unrepaid"');
    expect(advanceForm).toContain('value: "partial"');
    expect(advanceForm).toContain('value: "full"');
    expect(advanceForm).toContain("historicalRepaidYuan");
  });

  it("在 route-records.ts 静态注册全部 9 条三类收款全屏路由且带准确岗位守卫", () => {
    const children = webAdminRoutes.find(route => route.path === "/")?.children ?? [];
    const expectedWritePaths = [
      "资金账户/项目现金回流/新建",
      "资金账户/项目现金回流/:id/修改",
      "资金账户/垫资借款/新建",
      "资金账户/垫资借款/:id/修改",
      "资金账户/营业外收入/新建",
      "资金账户/营业外收入/:id/修改"
    ];
    const expectedDetailPaths = [
      "资金账户/项目现金回流/:id",
      "资金账户/垫资借款/:id",
      "资金账户/营业外收入/:id"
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
