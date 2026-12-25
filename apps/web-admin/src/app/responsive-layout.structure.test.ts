import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadTDesignExportMap, resolveTDesignComponentName } from "../../scripts/tdesign-auto-import";

function source(relativePath: string) {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const tokens = source("./design-tokens.css");
const layout = source("./responsive-layout.css");
const main = source("../main.ts");

describe("responsive layout foundation", () => {
  it("loads responsive layout after the design tokens", () => {
    expect(main.indexOf('import "./app/design-tokens.css"')).toBeGreaterThan(-1);
    expect(main.indexOf('import "./app/responsive-layout.css"')).toBeGreaterThan(
      main.indexOf('import "./app/design-tokens.css"')
    );
  });

  it("defines semantic table and workspace widths as tokens", () => {
    expect(tokens).toContain("--jg-layout-page-min-width-fallback: 720px");
    expect(tokens).toContain("--jg-layout-ledger-table-min-width: 960px");
    expect(tokens).toContain("--jg-layout-workspace-min-width-standard: 1040px");
    expect(tokens).toContain("--jg-layout-workspace-min-width-wide: 1680px");
    expect(tokens).toContain("--jg-layout-detail-max-width: 1440px");
    expect(tokens).toContain("--jg-layout-content-max-width: 1920px");
    expect(tokens).toContain("--jg-table-col-money: 164px");
  });

  it("enforces WCAG AA contrast tokens, restrained motion tokens, reduced-motion fallback, and Dropdown registration", () => {
    const businessLayout = source("./business-layout.css");
    expect(tokens).toContain("--jg-color-text-tertiary: #646e7b");
    expect(tokens).toContain("--jg-color-border-strong: #86909c");
    expect(tokens).toContain("--jg-color-success: #008026");
    expect(tokens).toContain("--jg-color-warning: #b85000");
    expect(tokens).toContain("--jg-status-success-ink: #00701e");
    expect(tokens).toContain("--jg-status-warning-ink: #954700");
    expect(tokens).toContain("--td-success-color: var(--jg-color-success)");
    expect(tokens).toContain("--td-warning-color: var(--jg-color-warning)");
    expect(tokens).toContain("--jg-duration-fast: 120ms");
    expect(tokens).toContain("--jg-duration-base: 180ms");
    expect(tokens).toContain("--jg-duration-slow: 240ms");
    expect(tokens).toContain("--jg-ease-standard: cubic-bezier(0.2, 0, 0, 1)");
    expect(tokens).toContain("--jg-ease-exit: cubic-bezier(0.4, 0, 1, 1)");
    expect(tokens).toContain("--jg-shadow-scroll-left:");
    expect(tokens).toContain("--jg-shadow-scroll-right:");
    expect(tokens).toContain("@media (prefers-reduced-motion: reduce)");
    expect(tokens).toContain("transition-duration: 0.01ms !important");
    expect(tokens).toContain(".t-tag--light.t-tag--success");
    expect(tokens).toContain(".t-tag--light.t-tag--warning");
    expect(businessLayout).not.toContain(".t-dialog--top { padding-top: 0; }");
    const dropdownExport = resolveTDesignComponentName("t-dropdown");
    expect(dropdownExport).toBe("Dropdown");
    expect(loadTDesignExportMap().get(dropdownExport!)).toEqual({
      sourceExport: "Dropdown",
      subpath: "dropdown/index.mjs"
    });
  });

  it("assigns horizontal scrolling, fixed-column gradient shadows, and mono-code ellipsis to table regions", () => {
    expect(layout).toContain(".jg-table-region .t-table__content");
    expect(layout).toContain(".jg-workspace-scroll");
    expect(layout).toContain("overscroll-behavior-inline: contain");
    expect(layout).not.toMatch(/(?<!-)width:\s*100vw/u);
    expect(layout).toContain("max-height: calc(100dvh - var(--jg-space-xxl))");
    expect(layout).toContain(".t-table__content--scrollable-to-right .t-table__cell--fixed-right-first::after");
    expect(layout).toContain("background: var(--jg-shadow-scroll-right)");
    expect(layout).toContain(".t-table__content--scrollable-to-left .t-table__cell--fixed-left-last::after");
    expect(layout).toContain("background: var(--jg-shadow-scroll-left)");
    expect(layout).toContain("text-overflow: ellipsis");
    expect(layout).toContain(".jg-ledger-table--viewport .t-table__content");
    expect(layout).toContain(".jg-ledger-table--viewport .t-table thead th");
    expect(layout).toContain(".jg-ledger-table--viewport .t-table thead th.t-table__cell--fixed-left");
    expect(layout).toContain(".jg-ledger-table--viewport .t-table thead th.t-table__cell--fixed-right");
    expect(tokens).toContain("--jg-z-table-sticky: 34;");
    expect(tokens).toContain("--jg-z-table-sticky-fixed: 36;");
    expect(tokens).toContain("--jg-z-header: 40;");
    expect(tokens).toContain("--jg-z-fullscreen-page: 1200;");
    expect(tokens).toContain("--jg-z-skip-link: 2000;");
    expect(tokens).toContain("--jg-z-image-viewer: 2550;");
    expect(tokens).toContain("--jg-z-dialog-confirm: 2560;");
    expect(tokens).toContain("--jg-z-popup: 5500;");
    expect(tokens).toContain("--jg-layout-mobile-bottom-nav-height: 60px;");
    expect(layout).toContain("z-index: var(--jg-z-table-sticky);");
    expect(layout).toContain("z-index: var(--jg-z-table-sticky-fixed);");
  });

  it("targets real TDesign fullscreen dialog classes (.t-dialog__fullscreen / .t-dialog__position_fullscreen) with zero dead selectors", () => {
    expect(layout).toContain(".t-dialog__position.t-dialog__position_fullscreen");
    expect(layout).toContain(".t-dialog:not(.t-dialog__fullscreen)");
    expect(layout).toContain(".t-dialog.t-dialog__fullscreen");
    expect(layout).not.toContain(".t-dialog--full-screen");
  });

  it("caps TDesign table/loading/affix layers below summary/batch/sticky/header and fixes overflow/safe-area regressions", () => {
    const adminLayout = source("./AdminLayout.vue");
    const batchBar = source("../components/BatchSelectionActionBar.vue");
    const modalDialog = source("../components/JgModalDialog.vue");
    const takeover = source("../pages/contracts/ContractTakeoverPage.vue");
    const auditPage = source("../pages/audit/AuditLogPage.vue");
    const orgPage = source("../pages/organization/OrganizationManagementPage.vue");
    const companyPage = source("../pages/company-entities/CompanyEntityListPage.vue");
    const statementDialog = source("../pages/contracts/components/ContractCounterpartyStatementDialog.vue");

    // Non-fixed table footer stays static; fixed/virtual/affixed/divider/resize/loading/affix stay <= 36
    expect(layout).toContain(".t-table .t-table__footer:not(.t-table__footer--fixed)");
    expect(layout).toContain(".t-table .t-table__footer.t-table__footer--fixed");
    expect(layout).toContain(".t-table .t-table__header.t-table__header--fixed");
    expect(layout).toContain(".t-table .t-table__virtual-scroll-header");
    expect(layout).toContain(".t-table .t-table__scroll-bar-divider");
    expect(layout).toContain(".t-table.t-table .t-table__resize-line");
    expect(layout).toContain(".t-table.t-table .t-loading--full");
    expect(layout).toContain(".t-loading--full:not(.t-loading__fullscreen)");
    expect(layout).toContain(".t-table .t-affix");
    expect(layout).toContain(".jg-fullscreen-page .t-table .t-affix:has(> .t-table__scrollbar--obvious)");

    // Keep .content free of isolation/z-index stacking contexts as defense-in-depth alongside attach="body"
    const contentBlock = adminLayout.match(/\.content\s*\{([^}]*)\}/u)?.[1] ?? "";
    expect(contentBlock).not.toContain("isolation:");
    expect(contentBlock).not.toMatch(/\bz-index\s*:/u);

    // Discard-confirmation dialogs must stay below watermark (2600) and lock screen (2700)
    const fullscreenPage = source("../components/JgFullscreenActionPage.vue");
    expect(modalDialog).toContain(':z-index="2560"');
    expect(modalDialog).not.toContain(':z-index="2800"');
    expect(fullscreenPage).toContain(':z-index="2560"');
    expect(fullscreenPage).not.toContain(':z-index="2800"');
    expect(fullscreenPage).toContain("z-index: var(--jg-z-fullscreen-page);");

    // Header height token aligned across desktop (52px), mobile (56px), and scroll-padding-bottom moved to .content
    expect(tokens).toContain("--jg-layout-header-height: 56px;");
    expect(layout).not.toContain("scroll-padding-bottom: 80px;");
    expect(adminLayout).toContain("scroll-padding-bottom: calc(var(--jg-layout-mobile-bottom-nav-height) + var(--jg-space-lg-plus));");
    expect(adminLayout).toContain("height: var(--jg-layout-header-height);");

    // .jg-ledger-card uses overflow: clip so BatchSelectionActionBar stays sticky without double mobile bottom offset
    expect(tokens).toMatch(/\.jg-ledger-card\s*\{[^}]*overflow:\s*clip;/u);
    expect(batchBar).not.toContain("var(--jg-layout-mobile-bottom-nav-height, 60px)");

    // JgModalDialog avoids double safe-area inset and zeroes safe-area padding when keyboard is open
    expect(modalDialog).toContain("padding-bottom: 0;");
    expect(modalDialog).toContain('html[data-keyboard="open"] .t-dialog__ctx.jg-modal-dialog-ctx .t-dialog.jg-modal-dialog');

    // Sticky headers and rules popovers align below header + continuous approval bar and above table stickies
    expect(takeover).toContain(
      "top: calc(var(--jg-layout-header-height) + var(--jg-layout-continuous-bar-offset, 0px)); z-index: var(--jg-z-summary-bar);"
    );
    for (const page of [auditPage, companyPage]) {
      expect(page).toContain("z-index: var(--jg-z-summary-bar);");
    }
    expect(orgPage).toMatch(/<t-popup[\s\S]*?入职与安全说明[\s\S]*?<\/t-popup>/u);

    // Counterparty statement dialog attaches to body and exposes visible class for print stylesheet
    expect(statementDialog).toContain('attach="body"');
    expect(statementDialog).toContain("jg-statement-dialog--visible");

    // Global continuous approval sticky bar offset token & layout coordination
    const detailTabs = source("../components/JgDetailTabs.vue");
    const globalContinuousBar = source("../components/JgGlobalContinuousApprovalBar.vue");
    expect(tokens).toContain("--jg-layout-continuous-bar-height: 44px;");
    expect(tokens).toContain("--jg-layout-continuous-bar-offset: 0px;");
    expect(tokens).toContain(".admin-shell--continuous-approval");
    expect(adminLayout).toContain("admin-shell--continuous-approval");
    expect(adminLayout).toContain("<JgGlobalContinuousApprovalBar");
    expect(globalContinuousBar).toContain("top: var(--jg-layout-header-height);");
    expect(globalContinuousBar).toContain("z-index: var(--jg-z-sticky-bar);");
    expect(detailTabs).toContain(
      "top: calc(var(--jg-layout-header-height) + var(--jg-layout-continuous-bar-offset));"
    );
  });

  it("uses container-responsive shared business components", () => {
    for (const component of [
      "../components/JgPageHeader.vue",
      "../components/JgDetailHeader.vue",
      "../components/BusinessStatusSummary.vue",
      "../components/JgFilterBar.vue"
    ]) {
      expect(source(component)).toContain("container-type: inline-size");
      expect(source(component)).toContain("@container");
    }
  });
});
