import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./OwnerContractPanel.vue", import.meta.url), "utf8");

describe("OwnerContractPanel layout overflow & contractor fallback", () => {
  it("constrains grid/card width and wraps the table to prevent 1440px clipping", () => {
    expect(source).toMatch(/\.owner-contract-panel\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)[^}]*min-width:\s*0/s);
    expect(source).toContain(".owner-contract-panel :deep(.t-card__body)");
    expect(source).toContain('class="owner-contract-panel__table-wrap"');
    expect(source).toMatch(/\.owner-contract-panel__table-wrap\s*\{[^}]*min-width:\s*0[^}]*overflow-x:\s*auto/s);
    expect(source).toMatch(/\.owner-contract-panel__metric\s*\{[^}]*min-width:\s*0/s);
  });

  it("falls back to bound project contractor party display name before dash", () => {
    expect(source).toContain("contractorPartyDisplayName.value ||");
  });
});
