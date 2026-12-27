import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const tokensCss = readFileSync(new URL("./design-tokens.css", import.meta.url), "utf8");
const businessLayoutCss = readFileSync(new URL("./business-layout.css", import.meta.url), "utf8");
const fontsCss = readFileSync(new URL("./fonts.css", import.meta.url), "utf8");
const mainTs = readFileSync(new URL("../main.ts", import.meta.url), "utf8");
const indexHtml = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const woff2Path = fileURLToPath(new URL("../assets/fonts/inter-latin-digits-var.woff2", import.meta.url));
const licensePath = fileURLToPath(new URL("../assets/fonts/LICENSE-INTER.txt", import.meta.url));

function relativeLuminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map((channel) => (channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string): number {
  const [lighter, darker] = [relativeLuminance(foreground), relativeLuminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

function readHexToken(name: string): string {
  const match = tokensCss.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`));
  expect(match?.[1], `token ${name} must define a 6-digit hex color`).toBeTruthy();
  return match![1];
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("design tokens WCAG AA contrast & mobile viewport (P0-21 / P0-26)", () => {
  it("defines --td-error-color tokens and keeps error/empty text at WCAG AA contrast", () => {
    expect(tokensCss).toContain("--td-error-color: var(--jg-color-danger);");
    expect(tokensCss).toContain("--td-error-color-hover: var(--jg-color-danger-hover);");
    expect(tokensCss).toContain("--td-error-color-active: var(--jg-color-danger-active);");
    expect(tokensCss).toMatch(/\.t-table__empty\s*\{[^}]*color:\s*var\(--jg-color-text-tertiary\)/s);

    const dangerHex = readHexToken("--jg-color-danger");
    const tertiaryHex = readHexToken("--jg-color-text-tertiary");
    expect(dangerHex).toBe("#cb2634");
    expect(contrastRatio(dangerHex, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tertiaryHex, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("includes viewport-fit=cover in index.html for iOS safe-area insets", () => {
    expect(indexHtml).toContain("viewport-fit=cover");
  });

  it("defines C-tier calibrated micro-elevation, inset/surface tokens, radii, motion, neutral hover table tokens and AA zero-amount ink", () => {
    const cleanTokens = stripCssComments(tokensCss);
    const cleanLayout = stripCssComments(businessLayoutCss);

    expect(cleanTokens).toContain("--jg-color-bg-page: #eff1f5;");
    expect(cleanTokens).toContain("--jg-color-bg-inset: #f5f6f9;");
    expect(cleanTokens).toContain("--jg-color-border-surface: rgba(29, 33, 41, 0.09);");
    expect(cleanTokens).toContain("--jg-color-bg-zebra: #fafbfc;");
    expect(cleanTokens).toContain("--jg-color-bg-table-hover: #f7f8fa;");
    expect(cleanTokens).toContain("--jg-radius-paper: 2px;");
    expect(cleanTokens).toContain("--jg-radius-tag: 4px;");
    expect(cleanTokens).toContain("--jg-radius-control: 6px;");
    expect(cleanTokens).toContain("--jg-radius-panel: 8px;");
    expect(cleanTokens).toContain("--jg-radius-overlay: 10px;");
    expect(cleanTokens).toContain("--jg-shadow-card: none;");
    expect(cleanTokens).toContain("--jg-shadow-pin-edge: none;");
    expect(cleanTokens).toContain("--jg-transition-fast: 160ms cubic-bezier(0.2, 0, 0, 1);");
    expect(cleanTokens).toContain("--jg-transition-fast: 0.01ms linear;");

    // Screen micro-elevation tokens use cold neutral ink (29, 33, 41) exclusively, never Tailwind slate (15, 23, 42 / 17, 24, 39)
    const screenElevationBlock =
      cleanTokens.match(/@media\s+screen\s*\{\s*:root\s*\{([^}]*)\}\s*\}/u)?.[1] ?? "";
    expect(screenElevationBlock).toBeTruthy();
    expect(screenElevationBlock).toContain(
      "--jg-shadow-card: 0 1px 2px rgba(29, 33, 41, 0.04), 0 2px 8px -2px rgba(29, 33, 41, 0.05);"
    );
    expect(screenElevationBlock).toContain(
      "--jg-shadow-card-hover: 0 2px 6px -1px rgba(29, 33, 41, 0.06), 0 8px 20px -8px rgba(29, 33, 41, 0.11);"
    );
    expect(screenElevationBlock).toContain(
      "--jg-shadow-hero: 0 2px 4px -1px rgba(29, 33, 41, 0.05), 0 12px 28px -12px rgba(29, 33, 41, 0.14);"
    );
    expect(screenElevationBlock).toContain(
      "--jg-shadow-sticky: 0 1px 0 rgba(29, 33, 41, 0.06), 0 6px 16px -8px rgba(29, 33, 41, 0.11);"
    );
    expect(screenElevationBlock).toContain(
      "--jg-shadow-sticky-bottom: 0 -1px 0 rgba(29, 33, 41, 0.06), 0 -8px 20px -12px rgba(29, 33, 41, 0.12);"
    );
    expect(screenElevationBlock).toContain(
      "--jg-shadow-button-primary: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 1px 2px rgba(29, 33, 41, 0.16);"
    );
    expect(screenElevationBlock).toContain(
      "--jg-shadow-pin-edge: 0 0 10px -2px rgba(29, 33, 41, 0.08);"
    );
    expect(screenElevationBlock).toContain(
      "--jg-shadow-segment-thumb: 0 1px 2px rgba(29, 33, 41, 0.08), 0 0 0 1px rgba(29, 33, 41, 0.04);"
    );
    expect(screenElevationBlock).toContain("--jg-shadow-popover: inset 0 0 0 1px rgba(29, 33, 41,");
    expect(screenElevationBlock).toContain("--jg-shadow-overlay: inset 0 0 0 1px rgba(29, 33, 41,");
    expect(screenElevationBlock).not.toMatch(/rgba\(\s*15\s*,\s*23\s*,\s*42/u);
    expect(screenElevationBlock).not.toMatch(/rgba\(\s*17\s*,\s*24\s*,\s*39/u);

    // Zero-specificity nested double-shadow guard (including dialogs/drawers) & mobile downgrade
    expect(cleanTokens).toMatch(
      /:where\(\.jg-surface-panel,\s*\.jg-ledger-card,\s*\.content \.t-card,\s*\.t-dialog,\s*\.t-drawer\)\s+:where\(\.jg-surface-panel,\s*\.jg-ledger-card,\s*\.t-card\)\s*\{\s*--jg-shadow-card:\s*none;\s*\}/u
    );
    const mobileTokensBlock =
      cleanTokens.match(/@media\s*\(max-width:\s*767px\)\s*\{\s*:root\s*\{([^}]*)\}/u)?.[1] ?? "";
    expect(mobileTokensBlock).toContain("--jg-shadow-card: none;");
    expect(mobileTokensBlock).toContain("--jg-shadow-hero: none;");
    expect(mobileTokensBlock).toContain("--jg-shadow-card-hover: none;");
    expect(mobileTokensBlock).not.toContain("--jg-shadow-segment-thumb");
    expect(mobileTokensBlock).not.toContain("--jg-shadow-sticky-bottom");

    // Reusable elevation utilities: zero transform displacement to keep CJK typography sharp
    expect(cleanTokens).toMatch(/\.jg-elevation-hero\s*\{\s*box-shadow:\s*var\(--jg-shadow-hero\);\s*\}/u);
    const tileBlock = cleanTokens.match(/\.jg-elevation-tile\s*\{([^}]*)\}/u)?.[1] ?? "";
    expect(tileBlock).toContain("box-shadow: var(--jg-shadow-card);");
    expect(tileBlock).not.toContain("transform");
    expect(cleanTokens).toMatch(/\.jg-elevation-tile:hover\s*\{[^}]*box-shadow:\s*var\(--jg-shadow-card-hover\);/u);

    // Business layout binds .content .t-card and medium/large primary buttons (excluding .t-size-s & table buttons)
    expect(cleanLayout).toMatch(
      /\.content\s+\.t-card\s*\{[^}]*border-color:\s*var\(--jg-color-border-surface\);[^}]*box-shadow:\s*var\(--jg-shadow-card\);/u
    );
    expect(cleanLayout).toMatch(
      /\.t-button\.t-button--variant-base\.t-button--theme-primary[^{]*:not\(\.t-size-s\)[^{]*\{[^}]*box-shadow:\s*var\(--jg-shadow-button-primary\);/u
    );
    expect(cleanLayout).toMatch(
      /\.t-table\s+\.t-button\.t-button--variant-base\.t-button--theme-primary\s*\{\s*box-shadow:\s*none;\s*\}/u
    );

    const zeroHex = readHexToken("--jg-color-text-zero");
    expect(zeroHex).toBe("#646e7b");
    expect(contrastRatio(zeroHex, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("protects watermark & table-secondary red lines, shields TDesign badges from sup reset, and bridges TDesign to Arco tokens", () => {
    const cleanTokens = stripCssComments(tokensCss);
    const cleanLayout = stripCssComments(businessLayoutCss);

    // Red lines: watermark and table-secondary font-size must never change
    expect(cleanTokens).toContain("--jg-color-watermark: rgba(29, 33, 41, 0.055);");
    expect(cleanTokens).toContain("--td-text-color-watermark: var(--jg-color-watermark);");
    expect(cleanTokens).toContain("--jg-font-size-table-secondary: 14px;");

    // Wave 0 P0: sup typography reset must never hijack TDesign <sup class="t-badge--*">
    expect(cleanLayout).toContain('sup:not([class*="t-badge"]),');
    expect(cleanLayout).toMatch(/sup:not\(\[class\*="t-badge"\]\)\s*\{\s*top:\s*-0\.45em;\s*\}/);
    expect(cleanLayout).not.toMatch(/(?:^|\n)\s*sup\s*[,{]/);

    // text-autospace exemption covers money, amount, and date-text
    expect(cleanLayout).toMatch(/\.jg-money,\s*\.jg-amount,\s*\.jg-date-text,[\s\S]*?text-autospace:\s*no-autospace;/);

    // TDesign border bridge fix + Arco #165dff brand bridge (zero #0052d9)
    expect(cleanTokens).toContain("--td-component-border: var(--jg-color-border);");
    expect(cleanTokens).toContain("--td-border-level-1-color: var(--jg-color-border);");
    expect(cleanTokens).toContain("--td-border-level-2-color: var(--jg-color-border-control);");
    expect(cleanTokens).toContain("--td-brand-color-7: #165dff;");
    expect(cleanTokens).toContain("--td-brand-color-focus: var(--td-brand-color-2);");
    expect(cleanTokens).not.toMatch(/#0052d9/i);

    // Body form inputs retain >= 3:1 control border contrast
    expect(cleanTokens).toMatch(
      /\.t-form\s+\.t-input,\s*\.t-form\s+\.t-textarea__inner,\s*\.t-form\s+\.t-select-input,\s*\.t-form\s+\.t-input-number,\s*\.t-form\s+\.t-range-input\s*\{[^}]*--jg-color-border-strong/s
    );

    // Table headers use opaque surface background so fixed left/right columns never bleed through on horizontal scroll
    expect(cleanLayout).toMatch(/\.content\s+\.t-table\s+th\s*\{[^}]*background:\s*var\(--jg-color-bg-surface\);/s);
    expect(cleanTokens).toMatch(/\.jg-ledger-card__table\s+\.t-table\s+th\s*\{[^}]*background:\s*var\(--jg-color-bg-surface\);/s);

    // Zebra striping is opt-in via .jg-table--zebra rather than global on all .t-table rows
    expect(cleanTokens).toContain(".jg-table--zebra .t-table tbody > tr:nth-child(even) > td");
    expect(cleanTokens).not.toMatch(/(?:^|\n)\.t-table tbody > tr:nth-child\(even\) > td/);
  });

  it("keeps all 21+ enterprise text/surface pairs plus --jg-status-success-ink and --jg-color-text-tertiary at WCAG AA (>= 4.5:1)", () => {
    const pairs: Array<[string, string]> = [
      ["--jg-color-text-primary", "--jg-color-bg-surface"],
      ["--jg-color-text-primary", "--jg-color-bg-page"],
      ["--jg-color-text-primary", "--jg-color-bg-inset"],
      ["--jg-color-text-primary", "--jg-color-bg-muted"],
      ["--jg-color-text-primary", "--jg-color-bg-subtle"],
      ["--jg-color-text-primary", "--jg-color-bg-zebra"],
      ["--jg-color-text-primary", "--jg-color-bg-table-hover"],
      ["--jg-color-text-secondary", "--jg-color-bg-surface"],
      ["--jg-color-text-secondary", "--jg-color-bg-page"],
      ["--jg-color-text-secondary", "--jg-color-bg-inset"],
      ["--jg-color-text-secondary", "--jg-color-bg-muted"],
      ["--jg-color-text-secondary", "--jg-color-bg-subtle"],
      ["--jg-color-text-secondary", "--jg-color-bg-zebra"],
      ["--jg-color-text-secondary", "--jg-color-bg-table-hover"],
      ["--jg-color-text-tertiary", "--jg-color-bg-surface"],
      ["--jg-color-text-tertiary", "--jg-color-bg-page"],
      ["--jg-color-text-tertiary", "--jg-color-bg-inset"],
      ["--jg-color-text-tertiary", "--jg-color-bg-muted"],
      ["--jg-color-text-tertiary", "--jg-color-bg-subtle"],
      ["--jg-color-text-zero", "--jg-color-bg-surface"],
      ["--jg-color-brand", "--jg-color-bg-surface"],
      ["--jg-color-brand-hover", "--jg-color-bg-brand-soft"],
      ["--jg-color-success", "--jg-color-bg-surface"],
      ["--jg-status-success-ink", "--jg-color-bg-surface"],
      ["--jg-status-success-ink", "--jg-color-bg-success-soft"],
      ["--jg-color-warning", "--jg-color-bg-surface"],
      ["--jg-status-warning-ink", "--jg-color-bg-surface"],
      ["--jg-status-warning-ink", "--jg-color-bg-warning-soft"],
      ["--jg-color-danger", "--jg-color-bg-surface"],
      ["--jg-color-danger", "--jg-color-bg-danger-soft"],
      ["--jg-color-text-inverse", "--jg-color-brand"],
      ["--jg-color-text-inverse", "--jg-color-danger"],
      ["--jg-color-text-inverse", "--jg-color-success"]
    ];

    expect(pairs.length).toBeGreaterThanOrEqual(21);
    for (const [fgToken, bgToken] of pairs) {
      const ratio = contrastRatio(readHexToken(fgToken), readHexToken(bgToken));
      expect(ratio, `${fgToken} on ${bgToken} must meet WCAG AA >= 4.5:1`).toBeGreaterThanOrEqual(4.5);
    }

    expect(readHexToken("--jg-color-bg-page")).toBe("#eff1f5");
    expect(readHexToken("--jg-color-bg-inset")).toBe("#f5f6f9");

    const strongBorderRatio = contrastRatio(
      readHexToken("--jg-color-border-strong"),
      readHexToken("--jg-color-bg-surface")
    );
    expect(strongBorderRatio).toBeGreaterThanOrEqual(3.0);
  });

  it("locks Wave 1A optical font-size, line-height, letter-spacing and TDesign alignment tokens", () => {
    expect(tokensCss).toContain("--jg-font-size-compact: 13px;");
    expect(tokensCss).toContain("--jg-font-size-card-title: 16px;");
    expect(tokensCss).toContain("--jg-line-height-none: 1.15;");
    expect(tokensCss).toContain("--jg-line-height-compact: 1.42;");
    expect(tokensCss).toContain("--jg-line-height-relaxed: 1.68;");
    expect(tokensCss).toContain("--jg-letter-spacing-display: -0.02em;");
    expect(tokensCss).toContain("--jg-letter-spacing-title: -0.01em;");
    expect(tokensCss).toContain("--jg-letter-spacing-normal: 0em;");
    expect(tokensCss).toContain("--jg-letter-spacing-label: 0.02em;");
    expect(tokensCss).toContain("--jg-letter-spacing-code: 0.015em;");

    expect(tokensCss).toContain("--td-font-size-title-large: var(--jg-font-size-summary-value);");
    expect(tokensCss).toContain("--td-font-size-title-extraLarge: var(--jg-font-size-page-title);");
    expect(tokensCss).toContain("--td-font-title-medium:");
    expect(tokensCss).toContain("var(--td-line-height-title-medium)");
    // Never shrink TDesign native small body line-height (20px), preserving header button height parity
    expect(tokensCss).not.toContain("--td-line-height-body-small:");
  });

  it("sets body font-size to --jg-font-size-body while keeping html root font-size untouched (rem=16px)", () => {
    const cleanLayout = stripCssComments(businessLayoutCss);
    const bodyMatch = cleanLayout.match(/(?:^|\n)\s*body\s*\{([^}]*)\}/);
    expect(bodyMatch?.[1]).toBeTruthy();
    expect(bodyMatch![1]).toMatch(/font-size\s*:\s*var\(--jg-font-size-body\)\s*;/);
    expect(bodyMatch![1]).toMatch(/line-height\s*:\s*var\(--jg-line-height-body\)\s*;/);
    expect(bodyMatch![1]).toMatch(/text-autospace\s*:\s*normal\s*;/);
    expect(bodyMatch![1]).toMatch(/line-break\s*:\s*strict\s*;/);

    const htmlBlocks = [...cleanLayout.matchAll(/(?:^|\n)\s*html\s*\{([^}]*)\}/g)].map((m) => m[1]);
    expect(htmlBlocks.length).toBeGreaterThanOrEqual(1);
    for (const block of htmlBlocks) {
      expect(block).not.toMatch(/\bfont-size\s*:/i);
    }
    expect(cleanLayout).toMatch(/:where\(:lang\(zh\)\)\s+em\s*\{\s*font-style:\s*normal;\s*\}/);
  });

  it("loads fonts.css before design-tokens.css with identical safe unicode-range and compact self-hosted WOFF2 (< 60 KB)", () => {
    const fontsImportIdx = mainTs.indexOf('import "./app/fonts.css";');
    const tokensImportIdx = mainTs.indexOf('import "./app/design-tokens.css";');
    expect(fontsImportIdx).toBeGreaterThan(-1);
    expect(tokensImportIdx).toBeGreaterThan(fontsImportIdx);

    const cleanFonts = stripCssComments(fontsCss);
    const faceBlocks = [...cleanFonts.matchAll(/@font-face\s*\{([^}]*)\}/gi)].map((m) => m[1]);
    expect(faceBlocks).toHaveLength(2);

    const normalizeRange = (block: string) => {
      const m = block.match(/unicode-range\s*:\s*([^;]+);/i);
      expect(m?.[1], "every @font-face in fonts.css must declare unicode-range").toBeTruthy();
      return m![1].replace(/\s+/g, " ").trim().toUpperCase();
    };

    const primaryRange = normalizeRange(faceBlocks[0]);
    const fallbackRange = normalizeRange(faceBlocks[1]);
    expect(primaryRange).toBe(fallbackRange);

    for (const forbidden of ["U+FFE5", "U+2026", "U+2014"]) {
      expect(primaryRange).not.toContain(forbidden);
    }
    expect(cleanFonts).not.toContain('local("Roboto")');
    expect(cleanFonts).toContain('local("Arial")');
    expect(cleanFonts).toContain("size-adjust: 106.92%");

    expect(existsSync(woff2Path)).toBe(true);
    expect(existsSync(licensePath)).toBe(true);
    const byteSize = statSync(woff2Path).size;
    expect(byteSize).toBeGreaterThan(10 * 1024);
    expect(byteSize).toBeLessThan(60 * 1024);
  });
});
