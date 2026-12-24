import { readFileSync } from "node:fs";
import path from "node:path";
import { compileStyle, parse } from "vue/compiler-sfc";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(__dirname, "..");

function readSrc(relativePath: string): string {
  return readFileSync(path.join(srcRoot, relativePath), "utf8");
}

function compileScopedStyles(relativePath: string): string {
  const filename = path.basename(relativePath);
  const { descriptor } = parse(readSrc(relativePath), { filename });
  return descriptor.styles
    .map((style) => {
      const result = compileStyle({
        source: style.content,
        filename,
        id: "data-v-regression",
        scoped: Boolean(style.scoped)
      });
      expect(result.errors).toEqual([]);
      return result.code;
    })
    .join("\n");
}

describe("TDesign control anti-overflow & JgFilterBar layout regression", () => {
  it("enforces width: 100% on non-auto-width .t-input__inner and min-width: 0 on control wrappers in business-layout.css", () => {
    const businessLayout = readSrc("app/business-layout.css");
    expect(businessLayout).toContain(
      ".t-input__wrap:not(.t-input--auto-width) > .t-input > .t-input__inner { width: 100%; }"
    );
    expect(businessLayout).toContain(
      ".t-select__wrap, .t-input__wrap:not(.t-input--auto-width), .t-date-picker, .t-date-range-picker { min-width: 0; max-width: 100%; }"
    );
  });

  it("keeps JgFilterBar single-column grid constrained and lowers .filter-field--keyword default specificity via :where()", () => {
    const filterBarSource = readSrc("components/JgFilterBar.vue");
    expect(filterBarSource).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(filterBarSource).toContain(
      ":where(.jg-filter-bar__filters :deep(.filter-field--keyword))"
    );
    expect(filterBarSource).toContain(":where(.jg-filter-bar__filters :deep(.filter-field))");

    const compiled = compileScopedStyles("components/JgFilterBar.vue");
    expect(compiled).toContain(
      ":where(.jg-filter-bar__filters[data-v-regression] .filter-field--keyword)"
    );
    expect(compiled).toContain(
      ":where(.jg-filter-bar__filters[data-v-regression] .filter-field)"
    );
    expect(compiled).toContain(
      ":where(.jg-filter-bar__filters[data-v-regression] .filter-field .t-date-picker)"
    );
  });

  it("guards shared form-control & action-bar components against grid track inflation and 0px button crowding", () => {
    const entryField = readSrc("components/BusinessEntryFieldControl.vue");
    expect(entryField).toContain("grid-template-columns: minmax(0, 1fr);");

    const invoiceSlot = readSrc("components/JgInvoiceSlotCard.vue");
    expect(invoiceSlot).toMatch(/\.jg-invoice-slot__field\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/u);

    const relationshipLedger = readSrc("components/ContractRelationshipLedger.vue");
    expect(relationshipLedger).toContain(".relationship-ledger__filters > :deep(.t-date-picker)");

    const resultState = readSrc("components/JgResultState.vue");
    expect(resultState).toMatch(/<t-space[\s\S]*?break-line/u);

    const batchBar = readSrc("components/BatchSelectionActionBar.vue");
    expect(batchBar).toMatch(/\.jg-batch-selection-bar__actions\s*\{[^}]*flex-wrap:\s*wrap/u);

    for (const panelPath of [
      "components/ContractBankVerificationPanel.vue",
      "components/ContractProxyExecutionPanel.vue",
      "components/ContractEconomicReviewPanel.vue",
      "components/UpwardContractAmountPanel.vue",
      "components/UpwardReceiptMatchPanel.vue",
      "components/CompanyBankEventSelect.vue"
    ]) {
      const content = readSrc(panelPath);
      expect(content, `${panelPath} must define flex-wrap gap action containers`).toContain(
        "flex-wrap: wrap;"
      );
      expect(content, `${panelPath} must constrain single-column grids`).toContain(
        "grid-template-columns: minmax(0, 1fr);"
      );
    }
  });
});
