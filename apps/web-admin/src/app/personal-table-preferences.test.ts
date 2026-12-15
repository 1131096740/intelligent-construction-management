import { describe, expect, it, vi } from "vitest";
import {
  defaultPersonalTablePreferences,
  mergeAddedDefaultColumns,
  normalizeTableDensity,
  normalizeVisibleColumnKeys,
  PERSONAL_TABLE_MAX_COLUMN_WIDTH,
  PERSONAL_TABLE_MIN_COLUMN_WIDTH,
  readPersonalTablePreferences,
  writePersonalTablePreferences
} from "./personal-table-preferences";

describe("personal table preferences", () => {
  const allKeys = ["type", "title", "project", "operation"];

  it("creates v3 default preferences with all columns visible, standard density, and no override", () => {
    expect(defaultPersonalTablePreferences(allKeys)).toEqual({
      query: "",
      visibleColumnKeys: allKeys,
      columnOrder: allKeys,
      columnWidths: {},
      sort: null,
      density: "standard"
    });
  });

  it("normalizes invalid, duplicate, and unknown column keys", () => {
    expect(normalizeVisibleColumnKeys(["title", "title", "bad"], allKeys)).toEqual(["title"]);
    expect(normalizeVisibleColumnKeys(["bad"], allKeys)).toEqual(allKeys);
    expect(normalizeVisibleColumnKeys(null, allKeys)).toEqual(allKeys);
  });

  it("normalizes density values and defaults legacy or invalid values to standard", () => {
    expect(normalizeTableDensity("expanded")).toBe("expanded");
    expect(normalizeTableDensity("standard")).toBe("standard");
    expect(normalizeTableDensity(undefined)).toBe("standard");
    expect(normalizeTableDensity("compact")).toBe("standard");
  });

  it("reads legacy stored query and visible columns safely with default standard density", () => {
    const storage = {
      getItem: vi.fn(() =>
        JSON.stringify({
          query: "合同 项目A",
          visibleColumnKeys: ["title", "project", "bad"]
        })
      )
    };

    expect(readPersonalTablePreferences(storage, "table-key", allKeys)).toEqual({
      query: "合同 项目A",
      visibleColumnKeys: ["title", "project"],
      columnOrder: allKeys,
      columnWidths: {},
      sort: null,
      density: "standard"
    });
  });

  it("falls back to defaults when storage is unavailable or malformed", () => {
    expect(readPersonalTablePreferences(null, "table-key", allKeys)).toEqual(
      defaultPersonalTablePreferences(allKeys)
    );
    expect(readPersonalTablePreferences({ getItem: vi.fn(() => "{bad") }, "table-key", allKeys)).toEqual(
      defaultPersonalTablePreferences(allKeys)
    );
  });

  it("reads column order, widths up to 800px, sort, and density while ignoring unknown keys", () => {
    const storage = {
      getItem: vi.fn(() =>
        JSON.stringify({
          query: "付款",
          visibleColumnKeys: ["title", "project"],
          columnOrder: ["project", "bad", "title"],
          columnWidths: { title: 240, type: 20, project: 9999, operation: 740, bad: 100 },
          sort: { key: "project", direction: "asc" },
          density: "expanded"
        })
      )
    };

    expect(readPersonalTablePreferences(storage, "table-key", allKeys)).toEqual({
      query: "付款",
      visibleColumnKeys: ["title", "project"],
      columnOrder: ["project", "title", "type", "operation"],
      columnWidths: {
        title: 240,
        type: PERSONAL_TABLE_MIN_COLUMN_WIDTH,
        project: PERSONAL_TABLE_MAX_COLUMN_WIDTH,
        operation: 740
      },
      sort: { key: "project", direction: "asc" },
      density: "expanded"
    });
  });

  it("writes preferences as compact JSON including optional density", () => {
    const storage = { setItem: vi.fn() };

    writePersonalTablePreferences(storage, "table-key", {
      query: "付款",
      visibleColumnKeys: ["title"],
      density: "expanded"
    });

    expect(storage.setItem).toHaveBeenCalledWith(
      "table-key",
      JSON.stringify({ query: "付款", visibleColumnKeys: ["title"], density: "expanded" })
    );
  });

  it("merges newly added default columns into legacy saved preferences while honoring explicitly hidden columns", () => {
    const extendedKeys = ["type", "title", "project", "initiator", "operation"];
    const legacyStorage = {
      getItem: vi.fn(() => JSON.stringify({ visibleColumnKeys: ["type", "title"] }))
    };
    expect(
      mergeAddedDefaultColumns(legacyStorage, "table-key", ["type", "title"], extendedKeys, ["initiator"])
    ).toEqual(["type", "title", "initiator"]);

    const knownStorage = {
      getItem: vi.fn(() =>
        JSON.stringify({
          visibleColumnKeys: ["type", "title"],
          knownColumnKeys: extendedKeys
        })
      )
    };
    expect(
      mergeAddedDefaultColumns(knownStorage, "table-key", ["type", "title"], extendedKeys, ["initiator"])
    ).toEqual(["type", "title"]);
  });
});
