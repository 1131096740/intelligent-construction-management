import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./ContractRelationshipLedger.vue", import.meta.url), "utf8");

describe("ContractRelationshipLedger unified table upgrade", () => {
  it("uses JgLedgerTable + useTablePreferences with initiatorName, createdAt, header sorting, and no ellipsis", () => {
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain("useTablePreferences");
    expect(source).toContain('pageId: "contract-relationship-ledger"');
    expect(source).toContain('key: "initiatorName", label: "经办人"');
    expect(source).toContain('key: "createdAt", label: "创建时间"');
    expect(source).toContain('key: "name", label: "业务名称"');
    expect(source).toContain("<JgLedgerSummaryCell");
    expect(source).toContain("@sort-change=");
    expect(source).toContain("sort: activeServerSort.value");
    expect(source).toContain(':label="row.reference || \'—\'"');
    expect(source).not.toContain("ellipsis: true");
  });
});
