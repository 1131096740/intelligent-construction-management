import { readFileSync } from "node:fs";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import JgApprovalDetailShell from "./JgApprovalDetailShell.vue";

function readSource(relativePath: string) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

describe("JgApprovalDetailShell", () => {
  it("renders fallthrough page classes, header slot, loading skeleton, and body slot in order", async () => {
    const app = createSSRApp({
      render() {
        return h(
          JgApprovalDetailShell,
          {
            class: "contract-detail-page jg-responsive-detail",
            loading: true,
            loadingLabel: "正在读取合同详情",
            loadingDescription: "正在读取关联数据，请稍候。",
            skeletonTabCount: 5,
            skeletonGridCount: 4
          },
          {
            header: () => h("header", { class: "mock-header" }, "页头"),
            default: () => h("div", { class: "mock-body" }, "正文")
          }
        );
      }
    });

    const html = await renderToString(app);
    expect(html).toContain('class="jg-approval-detail-shell contract-detail-page jg-responsive-detail"');
    expect(html).toContain('aria-label="正在读取合同详情"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("正在读取关联数据，请稍候。");
    expect(html.match(/<span[^>]*><\/span>/g)).toHaveLength(5 + 2 + 4);
    expect(html.indexOf("mock-header")).toBeLessThan(html.indexOf("detail-loading-skeleton"));
    expect(html.indexOf("detail-loading-skeleton")).toBeLessThan(html.indexOf("mock-body"));
  });

  it("omits loading skeleton when loading is false", async () => {
    const app = createSSRApp({
      render() {
        return h(
          JgApprovalDetailShell,
          { class: "spot-procurement-detail" },
          {
            default: () => h("div", { class: "mock-body" }, "详情内容")
          }
        );
      }
    });

    const html = await renderToString(app);
    expect(html).toContain('class="jg-approval-detail-shell spot-procurement-detail"');
    expect(html).not.toContain("detail-loading-skeleton");
    expect(html).toContain("详情内容");
  });

  it("supports #mobile-sticky slot with bottom-padding guard on <= 767px viewports", async () => {
    const app = createSSRApp({
      render() {
        return h(
          JgApprovalDetailShell,
          { class: "payment-detail-page" },
          {
            default: () => h("div", { class: "mock-body" }, "正文"),
            "mobile-sticky": () => h("div", { class: "mock-sticky" }, "底部审批栏")
          }
        );
      }
    });

    const html = await renderToString(app);
    expect(html).toContain("jg-approval-detail-shell--with-mobile-sticky");
    expect(html).toContain("jg-approval-detail-shell__mobile-sticky");
    expect(html).toContain("底部审批栏");
  });

  it("registers shared approval-detail layout stylesheet and adopts JgApprovalDetailShell on all 7 approval detail pages", () => {
    const main = readSource("../main.ts");
    const layout = readSource("../app/approval-detail-layout.css");
    expect(main).toContain('import "./app/approval-detail-layout.css"');
    expect(main.indexOf('import "./app/approval-detail-layout.css"')).toBeGreaterThan(
      main.indexOf('import "./app/business-layout.css"')
    );
    expect(layout).toContain(".jg-approval-detail-shell");
    expect(layout).toContain(":where(.jg-approval-detail-shell) .detail-loading-skeleton");
    expect(layout).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\s*\(|box-shadow\s*:/u);

    const detailPages = [
      "../pages/contracts/ContractDetailPage.vue",
      "../pages/payments/PaymentDetailPage.vue",
      "../pages/settlements/SettlementDetailPage.vue",
      "../pages/expense-claims/ExpenseClaimDetailPage.vue",
      "../pages/spot-procurement/SpotProcurementPaymentDetailPage.vue",
      "../pages/spot-procurement/SpotProcurementDetailPage.vue",
      "../pages/projects/ProjectExpenseApprovalDetailPage.vue"
    ];

    for (const pagePath of detailPages) {
      const source = readSource(pagePath);
      expect(source, `${pagePath} should import JgApprovalDetailShell`).toContain("JgApprovalDetailShell");
      expect(source, `${pagePath} should mount <JgApprovalDetailShell`).toContain("<JgApprovalDetailShell");
      expect(source, `${pagePath} should not duplicate .detail-loading-skeleton markup`).not.toContain(
        'class="detail-loading-skeleton"'
      );
    }
  });
});
