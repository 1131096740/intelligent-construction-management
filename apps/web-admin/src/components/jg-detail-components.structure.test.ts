import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { toJgStatusTagView } from "./jg-status-tag.config";

function source(name: string) {
  return readFileSync(new URL(`./${name}.vue`, import.meta.url), "utf8");
}

function contractDetailSource() {
  return readFileSync(
    new URL("../pages/contracts/ContractDetailPage.vue", import.meta.url),
    "utf8"
  );
}

describe("Jg detail component compatibility layer", () => {
  it("normalizes an empty status label without changing its semantic tone", () => {
    expect(toJgStatusTagView("  ", "warning")).toEqual({
      label: "—",
      tone: "warning"
    });
  });

  it("keeps shared components constrained to their existing TDesign business adapters", () => {
    expect(source("JgDetailHeader")).toContain("jg-detail-header");
    expect(source("JgPageHeader")).toContain("jg-page-header");
    expect(source("JgTaskCard")).toContain("BusinessActionPanel");
    expect(source("ApprovalTimeline")).toContain("approval-timeline");
    expect(source("JgAttachmentPanel")).toContain("EvidenceFileCards");
    expect(source("JgDetailTabs")).toContain("position: sticky");
    expect(source("JgDetailTabs")).toContain(
      "top: calc(var(--jg-layout-header-height) + var(--jg-layout-continuous-bar-offset));"
    );
    expect(source("JgDetailTabs")).toContain("z-index: var(--jg-z-summary-bar);");
    expect(source("JgDetailTabs")).toContain("top: 0;");
    expect(source("JgDetailTabs")).toContain("overflow-x: auto");
    expect(source("JgStatusTag")).toContain("<t-tag");
  });

  it("uses core detail components in the contract detail page without fake task cards or raw fetch", () => {
    const source = contractDetailSource();
    for (const component of [
      "JgDetailHeader",
      "JgDetailTabs",
      "ApprovalProgressPanel",
      "JgAttachmentPanel"
    ]) {
      expect(source).toContain(`<${component}`);
      expect(source).toContain(`import ${component}`);
    }
    expect(source).not.toContain("<JgTaskCard");
    expect(source).toContain("fetchContractDetail");
    expect(source).not.toContain("fetch(");
  });
});
