import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

const workbench = read("./ContractWorkbenchPage.vue");
const takeover = read("./ContractTakeoverPage.vue");

describe("contract workspace responsive governance", () => {
  it("keeps horizontal scrolling inside the workbench step bar and the bill table", () => {
    const bill = read("./workbench/NotionBillTable.vue");
    expect(workbench).toContain("jg-responsive-workspace");
    expect(workbench).toContain('class="workbench-steps jg-workspace-scroll"');
    expect(bill).toContain("jg-table-region");
    expect(bill).toContain("<t-table");
  });

  it("keeps takeover cards static while each TDesign table owns its own horizontal scroll", () => {
    expect(takeover).toContain("jg-responsive-workspace");
    expect(takeover).toContain('data-jg-scroll-owner="child"');
    expect(takeover.match(/jg-table-region/g)?.length).toBeGreaterThanOrEqual(1);
    expect(takeover).toContain('scroll-mode="viewport"');
    expect(takeover).not.toContain("horizontal-scroll-affixed-bottom");
    expect(takeover).not.toMatch(/:deep\(\.t-card__body\)\s*\{[^}]*overflow-x/su);
  });

});
