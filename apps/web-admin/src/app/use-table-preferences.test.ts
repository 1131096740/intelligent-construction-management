import { ref } from "vue";
import { describe, expect, it } from "vitest";
import {
  buildPersonalTableStorageKey,
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "./use-table-preferences";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    }
  };
}

const SAMPLE_COLUMNS: JgLedgerColumnDefinition[] = [
  {
    key: "code",
    label: "单据编号",
    required: true,
    fixed: "left",
    defaultWidth: 160,
    minWidth: 120,
    cellRole: "code",
    sortable: true
  },
  {
    key: "type",
    label: "业务类型",
    defaultVisible: true,
    defaultWidth: 120,
    cellRole: "short"
  },
  {
    key: "projectName",
    label: "所属项目",
    defaultVisible: true,
    defaultWidth: 260,
    cellRole: "full-name"
  },
  {
    key: "summary",
    label: "申请事由",
    defaultVisible: true,
    defaultWidth: 320,
    cellRole: "summary"
  },
  {
    key: "amount",
    label: "申请金额",
    defaultVisible: false,
    defaultWidth: 160,
    cellRole: "money",
    sortable: true
  },
  {
    key: "actions",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 120,
    cellRole: "actions",
    resizable: false
  }
];

describe("useTablePreferences", () => {
  it("builds stable storage keys by pageId, schemaVersion, and userId", () => {
    expect(
      buildPersonalTableStorageKey({ pageId: "home-todo", schemaVersion: 2, userId: "user-1" })
    ).toBe("jiangkong:web-admin:table:home-todo:v2:user-1");
    expect(
      buildPersonalTableStorageKey({ pageId: "approval-center", schemaVersion: "v3", userId: "" })
    ).toBe("jiangkong:web-admin:table:approval-center:v3:anonymous");
  });

  it("initializes defaultVisible, required, density, and resolvedColumns with semantic classes and resize bounds", () => {
    const storage = createMemoryStorage();
    const prefs = useTablePreferences({
      pageId: "home-todo",
      schemaVersion: 1,
      userId: "u1",
      columns: SAMPLE_COLUMNS,
      storage
    });

    expect(prefs.visibleColumnKeys.value).toEqual([
      "code",
      "type",
      "projectName",
      "summary",
      "actions"
    ]);
    expect(prefs.density.value).toBe("standard");
    expect(prefs.hasCustomPreferences.value).toBe(false);

    const resolved = prefs.resolvedColumns.value;
    expect(resolved.map((col) => col.colKey)).toEqual([
      "code",
      "type",
      "projectName",
      "summary",
      "actions"
    ]);
    expect(resolved[0]).toMatchObject({
      colKey: "code",
      title: "单据编号",
      width: 160,
      minWidth: 120,
      fixed: "left",
      ellipsis: false,
      sorter: true,
      className: "jg-col-role--code",
      resize: { minWidth: 120, maxWidth: 800 }
    });
    expect(resolved[2]).toMatchObject({
      colKey: "projectName",
      className: "jg-col-role--full-name",
      ellipsis: false
    });
    // summary column gets default JgLedgerSummaryCell render function
    expect(typeof resolved[3].render).toBe("function");
    expect(resolved[4]).toMatchObject({
      colKey: "actions",
      fixed: "right",
      resizable: false,
      className: "jg-col-role--actions"
    });
  });

  it("keeps fixed left/right columns pinned regardless of columnOrder and aligns money columns right", () => {
    const storage = createMemoryStorage();
    const prefs = useTablePreferences({
      pageId: "home-todo",
      userId: "u1",
      columns: SAMPLE_COLUMNS,
      storage
    });

    prefs.setVisibleColumnKeys(["code", "amount", "summary", "projectName", "actions"]);
    prefs.setColumnOrder(["actions", "amount", "code", "summary", "type", "projectName"]);

    const resolved = prefs.resolvedColumns.value;
    expect(resolved.map((col) => col.colKey)).toEqual([
      "code",
      "amount",
      "summary",
      "projectName",
      "actions"
    ]);
    const amountCol = resolved.find((col) => col.colKey === "amount");
    expect(amountCol?.align).toBe("right");
    expect(amountCol?.className).toBe("jg-col-role--money");
  });

  it("enforces required columns so callers cannot hide them", () => {
    const storage = createMemoryStorage();
    const prefs = useTablePreferences({
      pageId: "home-todo",
      userId: "u1",
      columns: SAMPLE_COLUMNS,
      storage
    });

    prefs.setVisibleColumnKeys(["type"]);
    expect(prefs.visibleColumnKeys.value).toEqual(["type", "code", "actions"]);
  });

  it("persists column resize widths (clamped to minWidth..800), sort changes, and density", () => {
    const storage = createMemoryStorage();
    const prefs = useTablePreferences({
      pageId: "home-todo",
      userId: "u1",
      columns: SAMPLE_COLUMNS,
      storage
    });

    prefs.onColumnResize({
      columnsWidth: {
        code: 90, // below minWidth 120 -> clamped to 120
        summary: 760,
        projectName: 1200, // above 800 -> clamped to 800
        unknownKey: 300
      }
    });
    expect(prefs.columnWidths.value).toEqual({
      code: 120,
      summary: 760,
      projectName: 800
    });

    prefs.onSortChange({ sortBy: "amount", descending: true });
    expect(prefs.sort.value).toEqual({ key: "amount", direction: "desc" });
    expect(prefs.tDesignSort.value).toEqual({ sortBy: "amount", descending: true });

    prefs.onSortChange(undefined);
    expect(prefs.sort.value).toBeNull();
    expect(prefs.tDesignSort.value).toBeUndefined();

    prefs.setDensity("expanded");
    expect(prefs.density.value).toBe("expanded");
    expect(prefs.hasCustomPreferences.value).toBe(true);

    // Re-hydrating from storage restores all preferences cleanly
    const reloaded = useTablePreferences({
      pageId: "home-todo",
      userId: "u1",
      columns: SAMPLE_COLUMNS,
      storage
    });
    expect(reloaded.columnWidths.value).toEqual({ code: 120, summary: 760, projectName: 800 });
    expect(reloaded.density.value).toBe("expanded");

    reloaded.resetPreferences();
    expect(reloaded.density.value).toBe("standard");
    expect(reloaded.columnWidths.value).toEqual({});
    expect(reloaded.visibleColumnKeys.value).toEqual([
      "code",
      "type",
      "projectName",
      "summary",
      "actions"
    ]);
    expect(reloaded.hasCustomPreferences.value).toBe(false);
  });

  it("re-hydrates cleanly when reactive userId changes without leaking preferences across users", () => {
    const storage = createMemoryStorage();
    const userId = ref("user-a");

    const prefs = useTablePreferences({
      pageId: "approvals",
      userId,
      columns: SAMPLE_COLUMNS,
      storage
    });

    prefs.setDensity("expanded");
    prefs.setColumnWidths({ summary: 500 });

    userId.value = "user-b";
    expect(prefs.density.value).toBe("standard");
    expect(prefs.columnWidths.value).toEqual({});

    userId.value = "user-a";
    expect(prefs.density.value).toBe("expanded");
    expect(prefs.columnWidths.value).toEqual({ summary: 500 });
  });

  it("merges newly added default-visible columns when stored knownColumnKeys does not include them", () => {
    const key = buildPersonalTableStorageKey({ pageId: "approvals", schemaVersion: 1, userId: "u1" });
    const storage = createMemoryStorage({
      [key]: JSON.stringify({
        query: "",
        visibleColumnKeys: ["code", "type", "actions"],
        columnOrder: ["code", "type", "projectName", "actions"],
        columnWidths: {},
        sort: null,
        knownColumnKeys: ["code", "type", "projectName", "actions"]
      })
    });

    // projectName was known & explicitly hidden by user -> stays hidden;
    // summary is newly added defaultVisible: true -> auto-merged!
    const prefs = useTablePreferences({
      pageId: "approvals",
      schemaVersion: 1,
      userId: "u1",
      columns: SAMPLE_COLUMNS,
      storage
    });

    expect(prefs.visibleColumnKeys.value).toEqual(["code", "type", "actions", "summary"]);
  });
});
