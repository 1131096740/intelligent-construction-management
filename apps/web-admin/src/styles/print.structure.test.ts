import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("executive @media print stylesheet (#675 M3)", () => {
  const printCss = fs.readFileSync(path.join(srcRoot, "styles/print.css"), "utf8");
  const mainTs = fs.readFileSync(path.join(srcRoot, "main.ts"), "utf8");

  it("is imported by main.ts and defines A4 print rules", () => {
    expect(mainTs).toContain('import "./styles/print.css"');
    expect(printCss).toContain("@page");
    expect(printCss).toContain("@media print");
  });

  it("hides navigation chrome, command triggers, mobile bars, watermarks, and pagination", () => {
    for (const selector of [
      ".aside",
      ".header",
      ".jg-cmd-trigger",
      ".jg-command-palette",
      ".mobile-bottom",
      ".jg-mobile-sticky-bar",
      ".jg-global-continuous-bar",
      ".jg-screen-watermark-layer",
      ".t-watermark",
      ".t-pagination"
    ]) {
      expect(printCss, `print.css should hide ${selector}`).toContain(selector);
    }
  });

  it("expands main content cleanly and avoids splitting cards/rows across pages with token-only styling", () => {
    expect(printCss).toContain("break-inside: avoid");
    expect(printCss).toContain("max-width: none !important");
    expect(printCss).toContain("var(--jg-color-bg-surface)");
    expect(printCss).toContain("var(--jg-color-text-primary)");
    expect(printCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(printCss).not.toMatch(/\brgba?\s*\(/i);
    expect(printCss).not.toMatch(/box-shadow\s*:/i);
    // Multi-page ledger wrappers must NOT be forced into break-inside: avoid
    const breakAvoidBlocks = printCss.match(/[^{}]+\{[^}]*break-inside:\s*avoid[^}]*\}/gu) ?? [];
    for (const block of breakAvoidBlocks) {
      expect(block).not.toContain(".jg-ledger-card");
      expect(block).not.toContain(".t-card");
      expect(block).not.toContain(".content-panel");
    }
  });

  it("strips sticky/fixed columns, hides buttons/tabs/checkboxes, prevents orphan headings, and prints traceability watermark + page numbers", () => {
    expect(printCss).toContain("@bottom-center");
    expect(printCss).toContain("counter(page)");
    expect(printCss).toContain("counter(pages)");
    expect(printCss).toContain("position: static !important");
    expect(printCss).toContain(".t-table__cell--fixed-right");
    expect(printCss).toContain(".t-table__sort-icon");
    expect(printCss).toContain(".t-table .t-checkbox");
    expect(printCss).toContain(".t-tabs__nav");
    expect(printCss).toContain(".t-button");
    expect(printCss).toContain(".jg-ledger-column-setting");
    expect(printCss).toContain("break-after: avoid");
    expect(printCss).toContain("body::after");
    expect(printCss).toContain("data:image/svg+xml");
    expect(printCss).toContain("建工智管 · 内部受控资料 · 严禁外传");
    expect(printCss).toContain("print-color-adjust: exact");
    expect(printCss).toContain(".t-affix");
    expect(printCss).toContain(".t-table__scrollbar--obvious");
    expect(printCss).toContain(".t-table__footer");
    expect(printCss).toContain(".t-table__header--fixed");
    expect(printCss).toContain(".t-table__row--fixed-top");
    expect(printCss).toContain(".t-table__row--fixed-bottom");
    expect(printCss).toContain(".jg-detail-tabs");
    expect(printCss).toContain(".workbench-header");
    expect(printCss).toContain(".takeover-header--sticky");
    expect(printCss).toContain(".jg-batch-selection-bar");
    expect(printCss).toContain(".jg-modal-dialog__footer");
    expect(printCss).toContain("body:has(.jg-statement-dialog--visible) > :not(.jg-statement-dialog--visible)");
  });

  it("suppresses internal watermark and controlled page margins for external statements, protects table money/code cells, and sets orphans/widows without deprecated word-break", () => {
    expect(printCss).toContain("@page external-statement");
    const externalPageBlock = printCss.match(/@page\s+external-statement\s*\{[\s\S]*?\n\}/u)?.[0] ?? "";
    expect(externalPageBlock).toContain("@top-left");
    expect(externalPageBlock).toContain("@bottom-right");
    expect(externalPageBlock).toMatch(/@top-left\s*\{\s*content:\s*none;\s*\}/u);
    expect(externalPageBlock).toMatch(/@bottom-right\s*\{\s*content:\s*none;\s*\}/u);
    expect(externalPageBlock).toContain("counter(page)");
    expect(externalPageBlock).toContain("counter(pages)");

    // Named page must be attached on top-level body rather than deep .jg-statement-sheet to avoid leading blank pages
    expect(printCss).toMatch(/body:has\(\.jg-statement-dialog--visible\)\s*\{\s*page:\s*external-statement;\s*\}/u);
    expect(printCss).not.toMatch(/\.jg-statement-sheet[^{]*\{[^}]*page:\s*external-statement/u);

    // External statements must disable the internal diagonal confidentiality watermark
    expect(printCss).toMatch(
      /body:has\(\.jg-statement-dialog--visible\)::after\s*\{[^}]*display:\s*none\s*!important;[^}]*content:\s*none\s*!important;/u
    );

    // Pagination orphan/widow protection for prose blocks
    expect(printCss).toMatch(/p,\s*dd,\s*li\s*\{[^}]*orphans:\s*3;[^}]*widows:\s*3;/u);

    // Table money and code cells must not be split across lines in print
    const moneyPrintBlock =
      printCss.match(/\.t-table td \.jg-money[\s\S]*?\{[\s\S]*?\}/u)?.[0] ?? "";
    expect(moneyPrintBlock).toContain(".t-table td .jg-amount");
    expect(moneyPrintBlock).toContain(".t-table td .jg-mono-code");
    expect(moneyPrintBlock).toContain(".t-table td.jg-col-role--money");
    expect(moneyPrintBlock).toContain("white-space: nowrap !important;");
    expect(moneyPrintBlock).toContain("overflow-wrap: normal !important;");
    expect(moneyPrintBlock).toContain("word-break: keep-all !important;");
    expect(moneyPrintBlock).toContain("font-variant-numeric: tabular-nums lining-nums;");

    // Deprecated word-break: break-word must be replaced by overflow-wrap: break-word
    expect(printCss).not.toMatch(/word-break:\s*break-word/u);
    expect(printCss).toContain("overflow-wrap: break-word !important;");
  });

  it("zeroes all C-tier elevation shadow & surface background tokens via :root in @media print and outlines core surface blocks", () => {
    const printRootBlock = printCss.match(/@media\s+print\s*\{\s*:root\s*\{([^}]*)\}/u)?.[1] ?? "";
    expect(printRootBlock).toBeTruthy();

    for (const shadowToken of [
      "--jg-shadow-card: none;",
      "--jg-shadow-card-hover: none;",
      "--jg-shadow-hero: none;",
      "--jg-shadow-sticky: none;",
      "--jg-shadow-sticky-bottom: none;",
      "--jg-shadow-pin-edge: none;",
      "--jg-shadow-popover: none;",
      "--jg-shadow-overlay: none;",
      "--jg-shadow-paper: none;",
      "--jg-shadow-segment-thumb: none;",
      "--jg-shadow-button-primary: none;",
      "--td-shadow-1: none;",
      "--td-shadow-2: none;",
      "--td-shadow-3: none;",
      "--jg-color-bg-page: var(--jg-color-bg-surface);",
      "--jg-color-bg-inset: var(--jg-color-bg-surface);"
    ]) {
      expect(printRootBlock, `@media print :root must reset ${shadowToken}`).toContain(shadowToken);
    }

    for (const surfaceSelector of [
      ".jg-metric-strip",
      ".jg-approval-peek-pane",
      ".jg-detail-header",
      ".jg-ledger-card"
    ]) {
      expect(printCss, `print.css must include ${surfaceSelector} in white solid-border print rules`).toContain(
        surfaceSelector
      );
    }
  });
});
