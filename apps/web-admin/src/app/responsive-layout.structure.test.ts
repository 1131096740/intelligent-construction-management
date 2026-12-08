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

  it("enforces WCAG AA light-tag ink tokens, dialog top spacing, and Dropdown registration", () => {
    const businessLayout = source("./business-layout.css");
    expect(tokens).toContain("--jg-color-text-tertiary: #646e7b");
    expect(tokens).toContain("--jg-status-success-ink: #00701e");
    expect(tokens).toContain("--jg-status-warning-ink: #954700");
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

  it("assigns horizontal scrolling to explicit table or workspace regions", () => {
    expect(layout).toContain(".jg-table-region .t-table__content");
    expect(layout).toContain(".jg-workspace-scroll");
    expect(layout).toContain("overscroll-behavior-inline: contain");
    expect(layout).not.toMatch(/(?<!-)width:\s*100vw/u);
    expect(layout).toContain("max-height: calc(100dvh - var(--jg-space-xxl))");
  });

  it("uses container-responsive shared business components", () => {
    for (const component of [
      "../components/BusinessPageHeader.vue",
      "../components/BusinessDetailHeader.vue",
      "../components/BusinessStatusSummary.vue",
      "../components/BusinessTableToolbar.vue"
    ]) {
      expect(source(component)).toContain("container-type: inline-size");
      expect(source(component)).toContain("@container");
    }
  });
});
