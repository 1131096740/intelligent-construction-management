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
    }
  });
});
