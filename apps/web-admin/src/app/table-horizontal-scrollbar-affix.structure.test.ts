import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const readSource = (relativePath: string) =>
  readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");

function extractCssRuleBlock(source: string, selectorRegex: RegExp): string {
  const match = source.match(selectorRegex);
  if (!match) {
    throw new Error(`Expected CSS rule matching ${selectorRegex} not found`);
  }
  return match[1] ?? match[0];
}

const FIXED_CONTAINING_BLOCK_PROPS = [
  /\btransform\s*:/u,
  /\bfilter\s*:/u,
  /\bbackdrop-filter\s*:/u,
  /\bperspective\s*:/u,
  /\bwill-change\s*:\s*[^;\n]*(?:transform|filter|perspective)/u,
  /\bcontain\s*:\s*[^;\n]*(?:layout|paint|strict|content)/u
];

describe("table horizontal-scroll-affixed-bottom site-wide positioning guard", () => {
  it("keeps AdminLayout .content and .content__main free of position:fixed containing-block traps", () => {
    const adminLayout = readSource("./AdminLayout.vue");
    const contentBlock = extractCssRuleBlock(adminLayout, /\.content\s*\{([^}]*)\}/u);
    const contentMainBlock = extractCssRuleBlock(adminLayout, /\.content__main\s*\{([^}]*)\}/u);

    for (const forbidden of FIXED_CONTAINING_BLOCK_PROPS) {
      expect(contentBlock, `.content must not match ${forbidden}`).not.toMatch(forbidden);
      expect(contentMainBlock, `.content__main must not match ${forbidden}`).not.toMatch(forbidden);
    }

    // Container query on .content remains intact (inline-size containment does not trap position:fixed)
    expect(contentBlock).toContain("container-name: jg-content");
    expect(contentBlock).toContain("container-type: inline-size");
  });

  it("keeps responsive page wrappers and JgWorkbenchShell free of position:fixed containing-block traps", () => {
    const responsiveCss = readSource("./responsive-layout.css");
    const workbenchShell = readSource("../components/JgWorkbenchShell.vue");
    const pageWrapperBlock = extractCssRuleBlock(
      responsiveCss,
      /\.jg-responsive-page,[\s\S]*?\.jg-responsive-detail\s*\{([^}]*)\}/u
    );
    const workbenchBlock = extractCssRuleBlock(workbenchShell, /\.jg-workbench-shell\s*\{([^}]*)\}/u);

    for (const forbidden of FIXED_CONTAINING_BLOCK_PROPS) {
      expect(pageWrapperBlock, `responsive page wrapper must not match ${forbidden}`).not.toMatch(forbidden);
      expect(workbenchBlock, `.jg-workbench-shell must not match ${forbidden}`).not.toMatch(forbidden);
    }
  });

  it("enforces site-wide TDesign horizontal-scroll-affixed-bottom safeguards for overflow, multi-table, overlay, and mobile", () => {
    const responsiveCss = readSource("./responsive-layout.css");

    // 1. Opaque surface + hairline top divider when affixed on overflowing tables (token-only)
    expect(responsiveCss).toContain(".t-table--width-overflow .t-table__scrollbar--obvious");
    expect(responsiveCss).toContain(".t-table--width-overflow .t-affix > .t-table__scrollbar--obvious");
    expect(responsiveCss).toContain("background: var(--jg-color-bg-surface)");
    expect(responsiveCss).toContain("border-top-color: var(--jg-color-border-subtle)");

    // 2. Non-overflowing tables and opacity:0 multi-table scrollbars never intercept pointer events
    expect(responsiveCss).toContain(".t-table:not(.t-table--width-overflow) .t-affix:has(> .t-table__scrollbar--obvious)");
    expect(responsiveCss).toContain('.t-table .t-affix:has(> .t-table__scrollbar--obvious[style*="opacity: 0"])');
    expect(responsiveCss).toContain("pointer-events: none;");

    // 3. Inner overlay scroll containers (drawer/dialog) neutralize viewport-fixed affixing
    expect(responsiveCss).toContain(".t-drawer__body .t-table .t-affix:has(> .t-table__scrollbar--obvious)");
    expect(responsiveCss).toContain(".t-dialog__body .t-table .t-affix:has(> .t-table__scrollbar--obvious)");

    // 4. Mobile (<= 767px) hides desktop affixed mirror scrollbar so it never collides with .mobile-bottom
    const mobileBlock = responsiveCss.slice(responsiveCss.indexOf("@media (max-width: 767px)"));
    expect(mobileBlock).toContain(".t-table .t-affix:has(> .t-table__scrollbar--obvious)");
    expect(mobileBlock).toContain(".t-table .t-table__scrollbar--obvious");
    expect(mobileBlock).toContain("display: none;");
  });
});
