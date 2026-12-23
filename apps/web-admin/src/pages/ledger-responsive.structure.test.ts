import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const pages = {
  approval: readFileSync(new URL("./approval-center/ApprovalCenterPage.vue", import.meta.url), "utf8"),
  archive: readFileSync(new URL("./archives/ArchiveListPage.vue", import.meta.url), "utf8"),
  audit: readFileSync(new URL("./audit/AuditLogPage.vue", import.meta.url), "utf8"),
  delegation: readFileSync(new URL("./delegations/DelegationListPage.vue", import.meta.url), "utf8"),
  search: readFileSync(new URL("./search/GlobalSearchPage.vue", import.meta.url), "utf8")
};

describe("responsive operational ledgers", () => {
  it("registers all five pages as responsive ledgers with paired mobile fallbacks for @container rules", () => {
    for (const source of Object.values(pages)) {
      expect(source).toContain("jg-responsive-ledger");
      if (/@container[^{]*(?:max-width|width\s*<)/u.test(source)) {
        expect(source).toContain("@media (max-width: 767px)");
      }
      expect(source).not.toMatch(/overflow-x\s*:\s*(?:auto|scroll)/u);
    }
  });

  it("keeps each TDesign table inside an explicit local scroll region", () => {
    for (const source of [pages.archive, pages.audit, pages.search]) {
      expect(source).toContain("jg-table-region");
      expect(source).toContain('scroll-mode="viewport"');
      expect(source).not.toContain(':horizontal-scroll-affixed-bottom="true"');
    }
  });

  it("lets the approval and delegation lists reflow without wide data tables", () => {
    expect(pages.approval).toContain("@container jg-page");
    expect(pages.approval).not.toContain("<t-table");
    expect(pages.approval).not.toContain("jg-table-region");
    expect(pages.delegation).toContain("<BusinessRecordCard");
    expect(pages.delegation).not.toContain("<t-table");
  });

  it("does not add a shared invalid anchor to approval work items", () => {
    expect(pages.approval).not.toContain('hash: "#approval"');
  });
});
