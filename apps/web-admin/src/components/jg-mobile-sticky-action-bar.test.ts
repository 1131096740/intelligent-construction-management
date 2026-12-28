import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import JgMobileStickyActionBar, { splitStickySummary } from "./JgMobileStickyActionBar.vue";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const readSrc = (relativePath: string) => fs.readFileSync(path.join(srcRoot, relativePath), "utf8");

const TButtonStub = defineComponent({
  name: "TButton",
  props: {
    theme: { type: String, default: "default" },
    variant: { type: String, default: "base" }
  },
  setup(props, { slots }) {
    return () =>
      h(
        "span",
        { class: "t-button-stub", "data-theme": props.theme, "data-variant": props.variant },
        slots.default?.()
      );
  }
});

describe("JgMobileStickyActionBar and live todo badge (#675 M3)", () => {
  it("renders summary, primary and secondary buttons when visible, supports disabledReason tooltips, and omits DOM when hidden", async () => {
    const TTooltipStub = defineComponent({
      name: "TTooltip",
      inheritAttrs: false,
      setup(_props, { attrs, slots }) {
        return () => h("div", { class: "t-tooltip-stub", ...attrs }, slots.default?.());
      }
    });
    const visibleApp = createSSRApp(JgMobileStickyActionBar, {
      visible: true,
      summaryLabel: "付款审批 · ¥50,000.00",
      primaryLabel: "通过",
      secondaryLabel: "驳回",
      primaryDisabled: true,
      primaryDisabledReason: "请先完成复核检查"
    });
    visibleApp.component("t-button", TButtonStub);
    visibleApp.component("t-tooltip", TTooltipStub);
    const html = await renderToString(visibleApp);
    expect(html).toContain("jg-mobile-sticky-bar");
    expect(html).toContain("jg-no-print");
    expect(html).toContain("jg-mobile-sticky-bar__summary-title");
    expect(html).toContain("付款审批");
    expect(html).toContain("jg-mobile-sticky-bar__summary-amount");
    expect(html).toContain("¥50,000.00");
    expect(html).toContain("通过");
    expect(html).toContain("驳回");
    expect(html).toContain("请先完成复核检查");
    expect(html).toContain("jg-disabled-btn-wrap");

    // Explicit summaryAmount prop + negative/approx trailing amount parsing stay backward-compatible
    expect(splitStickySummary("超长合同进度款付款审批单 · -¥12,500,000.00")).toEqual({
      title: "超长合同进度款付款审批单",
      amount: "-¥12,500,000.00"
    });
    expect(splitStickySummary("付款审批 · ≈\u2212¥12,500.00")).toEqual({
      title: "付款审批",
      amount: "≈\u2212¥12,500.00"
    });
    expect(splitStickySummary("付款审批 · ≈-¥12,500.00")).toEqual({
      title: "付款审批",
      amount: "≈-¥12,500.00"
    });
    // Guard against unescaped range bug in character classes (must NOT match letters before/after ¥)
    expect(splitStickySummary("A¥100")).toEqual({ title: "A¥100", amount: "" });
    expect(splitStickySummary("¥A100")).toEqual({ title: "¥A100", amount: "" });
    expect(splitStickySummary("付款 A¥100")).toEqual({ title: "付款 A¥100", amount: "" });
    expect(splitStickySummary("付款审批", "¥88,000.00")).toEqual({
      title: "付款审批",
      amount: "¥88,000.00"
    });
    expect(splitStickySummary("合同审批办理")).toEqual({
      title: "合同审批办理",
      amount: ""
    });

    const hiddenApp = createSSRApp(JgMobileStickyActionBar, { visible: false });
    hiddenApp.component("t-button", TButtonStub);
    hiddenApp.component("t-tooltip", TTooltipStub);
    const hiddenHtml = await renderToString(hiddenApp);
    expect(hiddenHtml).not.toContain("jg-mobile-sticky-bar");

    // summaryVisibility="hidden" and showSummary=false hide the redundant summary row while keeping action buttons
    const noSummaryApp = createSSRApp(JgMobileStickyActionBar, {
      visible: true,
      summaryLabel: "付款审批 · ¥50,000.00",
      summaryVisibility: "hidden",
      primaryLabel: "通过",
      secondaryLabel: "退回"
    });
    noSummaryApp.component("t-button", TButtonStub);
    noSummaryApp.component("t-tooltip", TTooltipStub);
    const noSummaryHtml = await renderToString(noSummaryApp);
    expect(noSummaryHtml).toContain("jg-mobile-sticky-bar");
    expect(noSummaryHtml).not.toContain("jg-mobile-sticky-bar__summary");
    expect(noSummaryHtml).toContain("jg-mobile-sticky-bar__slot--secondary");
    expect(noSummaryHtml).toContain("jg-mobile-sticky-bar__slot--primary");

    // hiddenByTarget=true keeps spacer mounted (prevents scrollHeight bounce) while visually hiding bar
    const hiddenByTargetApp = createSSRApp(JgMobileStickyActionBar, {
      visible: true,
      hiddenByTarget: true,
      summaryLabel: "付款审批 · ¥50,000.00",
      primaryLabel: "通过",
      secondaryLabel: "驳回"
    });
    hiddenByTargetApp.component("t-button", TButtonStub);
    hiddenByTargetApp.component("t-tooltip", TTooltipStub);
    const hiddenByTargetHtml = await renderToString(hiddenByTargetApp);
    expect(hiddenByTargetHtml).toContain("jg-mobile-sticky-bar__spacer");
    expect(hiddenByTargetHtml).toContain("jg-mobile-sticky-bar--target-in-view");
    expect(hiddenByTargetHtml).toContain('aria-hidden="true"');
    expect(hiddenByTargetHtml).toContain("inert");
  });

  it("enforces < 768px mobile display, non-overlapping bottom nav offset, safe-area inset, >= 44px tap targets, and print hiding", () => {
    const source = readSrc("components/JgMobileStickyActionBar.vue");
    expect(source).toContain("@media (max-width: 767px)");
    expect(source).toContain("var(--jg-layout-mobile-bottom-nav-height");
    expect(source).toContain("var(--jg-visible-height, 100dvh)");
    expect(source).toContain("ResizeObserver");
    expect(source).toContain("flex-wrap: wrap;");
    expect(source).toContain("env(safe-area-inset-bottom)");
    expect(source).toContain("min-height: 44px");
    expect(source).toContain("var(--jg-color-bg-panel)");
    expect(source).toContain("var(--jg-color-border-subtle)");
    expect(source).toContain("@media print");
    expect(source).toContain('html[data-keyboard="open"]');
    expect(source).toContain(".jg-mobile-sticky-bar__summary-title");
    expect(source).toContain(".jg-mobile-sticky-bar__summary-amount");
    expect(source).toContain("flex: 0 0 auto;");
    expect(source).toContain("font-variant-numeric: tabular-nums lining-nums;");
    expect(source).toContain("IntersectionObserver");
    expect(source).toContain("flex: 1 1 0;");
    expect(source).toContain("flex: 2 1 0;");
    expect(source).toContain(".jg-mobile-sticky-bar--target-in-view");
    expect(source).toContain("opacity: 0;");
    expect(source).toContain("visibility: hidden;");
    expect(source).toContain("pointer-events: none;");
    expect(source).toContain("var(--jg-duration-fast)");
  });

  it("wires JgMobileStickyActionBar onto core approval and fund detail pages", () => {
    const pages = [
      "pages/contracts/ContractDetailPage.vue",
      "pages/settlements/SettlementDetailPage.vue",
      "pages/payments/PaymentDetailPage.vue",
      "pages/spot-procurement/SpotProcurementDetailPage.vue",
      "pages/spot-procurement/SpotProcurementPaymentDetailPage.vue",
      "pages/general-procurement/GeneralProcurementDetailPage.vue",
      "pages/expense-claims/ExpenseClaimDetailPage.vue",
      "pages/temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue",
      "pages/projects/ProjectExpenseApprovalDetailPage.vue",
      "pages/funds/FundAdvanceDetailPage.vue",
      "pages/funds/FundCashReturnDetailPage.vue",
      "pages/funds/NonOperatingIncomeDetailPage.vue",
      "pages/funds/OfflinePaidBackfillDetailPage.vue"
    ];
    for (const pagePath of pages) {
      const source = readSrc(pagePath);
      expect(source, `${pagePath} should mount JgMobileStickyActionBar`).toContain(
        "<JgMobileStickyActionBar"
      );
    }
  });

  it("exposes live ApprovalCenter todo badge and immediately restores persisted sidebarCollapsed state on reload", () => {
    const layout = readSrc("app/AdminLayout.vue");
    expect(layout).toContain('navigationBadgeCounts.value["/审批中心"]');
    expect(layout).toContain(':count="approvalTodoCount"');
    expect(layout).not.toContain('!["/首页", "/审批中心"].includes(path)');
    expect(layout).toContain("const sidebarCollapsed = ref(readSidebarCollapsed(auth.user?.id));");
    expect(layout).toContain("sidebarCollapsed.value = readSidebarCollapsed(auth.user?.id);");
  });
});
