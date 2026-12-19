import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tokensCss = readFileSync(new URL("./design-tokens.css", import.meta.url), "utf8");
const indexHtml = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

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

describe("design tokens WCAG AA contrast & mobile viewport (P0-21 / P0-26)", () => {
  it("defines --td-error-color tokens and keeps error/empty text at WCAG AA contrast", () => {
    expect(tokensCss).toContain("--td-error-color: var(--jg-color-danger);");
    expect(tokensCss).toContain("--td-error-color-hover: var(--jg-color-danger-hover);");
    expect(tokensCss).toContain("--td-error-color-active: var(--jg-color-danger-active);");
    expect(tokensCss).toMatch(/\.t-table__empty\s*\{[^}]*color:\s*var\(--jg-color-text-tertiary\)/s);

    const dangerHex = tokensCss.match(/--jg-color-danger:\s*(#[0-9a-fA-F]{6})/)?.[1];
    const tertiaryHex = tokensCss.match(/--jg-color-text-tertiary:\s*(#[0-9a-fA-F]{6})/)?.[1];
    expect(dangerHex).toBe("#cb2634");
    expect(tertiaryHex).toBeTruthy();
    expect(contrastRatio(dangerHex!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tertiaryHex!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("includes viewport-fit=cover in index.html for iOS safe-area insets", () => {
    expect(indexHtml).toContain("viewport-fit=cover");
  });

  it("defines 2.0 elevation, radii, motion, zebra/hover table tokens and AA zero-amount ink", () => {
    expect(tokensCss).toContain("--jg-color-bg-page: #f4f5f7;");
    expect(tokensCss).toContain("--jg-color-bg-zebra: #fafbfc;");
    expect(tokensCss).toContain("--jg-color-bg-table-hover: #f0f5ff;");
    expect(tokensCss).toContain("--jg-radius-control: 6px;");
    expect(tokensCss).toContain("--jg-radius-panel: 8px;");
    expect(tokensCss).toContain("--jg-radius-overlay: 10px;");
    expect(tokensCss).toContain("--jg-shadow-card:");
    expect(tokensCss).toContain("--jg-transition-fast: 160ms cubic-bezier(0.2, 0, 0, 1);");
    expect(tokensCss).toContain("--jg-transition-fast: 0.01ms linear;");

    const zeroHex = tokensCss.match(/--jg-color-text-zero:\s*(#[0-9a-fA-F]{6})/)?.[1];
    expect(zeroHex).toBe("#64748b");
    expect(contrastRatio(zeroHex!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });
});
