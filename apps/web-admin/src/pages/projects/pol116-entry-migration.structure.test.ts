import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function read(relativePath: string) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

describe("POL-19D unified user entry migration", () => {
  it("uses unified field adapters for construction-enterprise facts", () => {
    const overviewPage = read("./ProjectOperatingOverviewPage.vue");
    const operationsTab = read("./components/ProjectUpstreamAndExpenseTab.vue");
    expect(overviewPage).toContain("<ProjectUpstreamAndExpenseTab");
    expect(operationsTab).toContain("<BusinessEntryForm");
  });
});
