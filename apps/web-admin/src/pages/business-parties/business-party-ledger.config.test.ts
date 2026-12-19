import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BUSINESS_PARTY_LEDGER_COLUMNS,
  BUSINESS_PARTY_VERSION_COLUMNS,
  DEFAULT_BUSINESS_PARTY_SORT,
  DEFAULT_BUSINESS_PARTY_VERSION_SORT,
  parseTableSortContext,
  resolveNextDefaultDescSort,
  sortBusinessPartyRows,
  sortBusinessPartyVersions,
  type BusinessPartyListRow,
  type BusinessPartyVersionRow
} from "./business-party-ledger.config";

const listPageSource = readFileSync(new URL("./BusinessPartyListPage.vue", import.meta.url), "utf8");
const editorPageSource = readFileSync(new URL("./BusinessPartyEditorPage.vue", import.meta.url), "utf8");

describe("business-party ledger table config & sorting", () => {
  it("wires BusinessPartyListPage & BusinessPartyEditorPage to JgLedgerTable + useTablePreferences", () => {
    expect(listPageSource).toContain("<JgLedgerTable");
    expect(listPageSource).toContain('pageId: "business-party-ledger"');
    expect(listPageSource).toContain("schemaVersion: 2");
    expect(listPageSource).toContain('template #name="{ row }"');
    expect(listPageSource).toContain("<JgBusinessRecordLink");
    expect(listPageSource).toContain("formatBeijingDateTime");
    expect(listPageSource).not.toContain("<t-table");

    expect(editorPageSource).toContain("<JgLedgerTable");
    expect(editorPageSource).toContain('pageId: "business-party-versions"');
    expect(editorPageSource).toContain("latestVersionNo");
    expect(editorPageSource).not.toContain("<t-table");

    expect(BUSINESS_PARTY_LEDGER_COLUMNS.every((col) => col.ellipsis !== true)).toBe(true);
    expect(BUSINESS_PARTY_LEDGER_COLUMNS.find((col) => col.key === "name")).toMatchObject({
      required: true,
      fixed: "left",
      sortable: true
    });
    expect(BUSINESS_PARTY_LEDGER_COLUMNS.find((col) => col.key === "operation")).toMatchObject({
      required: true,
      fixed: "right"
    });
    expect(BUSINESS_PARTY_LEDGER_COLUMNS.find((col) => col.key === "updatedAt")?.defaultWidth).toBeGreaterThanOrEqual(184);
    expect(BUSINESS_PARTY_LEDGER_COLUMNS.find((col) => col.key === "createdAt")?.defaultWidth).toBeGreaterThanOrEqual(184);
    expect(BUSINESS_PARTY_VERSION_COLUMNS.find((col) => col.key === "versionNo")?.sortable).toBe(true);
  });

  it("cycles default desc sort smoothly (desc -> undefined -> asc -> undefined -> desc)", () => {
    const firstClick = resolveNextDefaultDescSort(
      parseTableSortContext(undefined),
      DEFAULT_BUSINESS_PARTY_SORT,
      DEFAULT_BUSINESS_PARTY_SORT
    );
    expect(firstClick).toEqual({ key: "createdAt", direction: "asc" });

    const secondClick = resolveNextDefaultDescSort(
      parseTableSortContext(undefined),
      firstClick,
      DEFAULT_BUSINESS_PARTY_SORT
    );
    expect(secondClick).toEqual({ key: "createdAt", direction: "desc" });

    const otherColClick = resolveNextDefaultDescSort(
      parseTableSortContext({ sortBy: "name", descending: false }),
      DEFAULT_BUSINESS_PARTY_SORT,
      DEFAULT_BUSINESS_PARTY_SORT
    );
    expect(otherColClick).toEqual({ key: "name", direction: "asc" });

    const clearOtherCol = resolveNextDefaultDescSort(
      parseTableSortContext(undefined),
      otherColClick,
      DEFAULT_BUSINESS_PARTY_SORT
    );
    expect(clearOtherCol).toEqual(DEFAULT_BUSINESS_PARTY_SORT);
  });

  it("sorts business party rows by createdAt, updatedAt, name, and status", () => {
    const rows: BusinessPartyListRow[] = [
      { id: "1", name: "乙公司", status: "inactive", createdAt: "2026-01-01T08:00:00.000Z", updatedAt: "2026-03-01T08:00:00.000Z" },
      { id: "2", name: "甲公司", status: "active", createdAt: "2026-02-01T08:00:00.000Z", updatedAt: "2026-02-15T08:00:00.000Z" }
    ];

    expect(sortBusinessPartyRows(rows, null).map((r) => r.id)).toEqual(["2", "1"]);
    expect(sortBusinessPartyRows(rows, { key: "createdAt", direction: "asc" }).map((r) => r.id)).toEqual(["1", "2"]);
    expect(sortBusinessPartyRows(rows, { key: "updatedAt", direction: "desc" }).map((r) => r.id)).toEqual(["1", "2"]);
    expect(sortBusinessPartyRows(rows, { key: "name", direction: "asc" }).map((r) => r.id)).toEqual(["2", "1"]);
    expect(sortBusinessPartyRows(rows, { key: "status", direction: "desc" }).map((r) => r.id)).toEqual(["2", "1"]);
  });

  it("sorts business party versions by versionNo and createdAt", () => {
    const versions: BusinessPartyVersionRow[] = [
      { id: "v1", versionNo: 1, snapshot: {}, createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "v2", versionNo: 2, snapshot: {}, createdAt: "2026-02-01T00:00:00.000Z" }
    ];
    expect(sortBusinessPartyVersions(versions, DEFAULT_BUSINESS_PARTY_VERSION_SORT).map((v) => v.versionNo)).toEqual([2, 1]);
    expect(sortBusinessPartyVersions(versions, { key: "versionNo", direction: "asc" }).map((v) => v.versionNo)).toEqual([1, 2]);
    expect(sortBusinessPartyVersions(versions, { key: "createdAt", direction: "asc" }).map((v) => v.versionNo)).toEqual([1, 2]);
  });
});
