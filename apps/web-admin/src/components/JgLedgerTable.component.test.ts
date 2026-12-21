/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ssrContextKey } from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { useTablePreferences, type JgLedgerColumnDefinition } from "../app/use-table-preferences";
import { LEDGER_VIEWPORT_MAX_HEIGHT } from "../lib/ledger-totals";
import JgLedgerTable from "./JgLedgerTable.vue";
import LedgerColumnSettings from "./LedgerColumnSettings.vue";
import { JgLedgerSummaryCell } from "./jg-ledger-table.config";

function attachClientRender(component: Record<string, unknown>, sfcUrl: URL) {
  if (typeof component.render === "function") return;
  const filename = fileURLToPath(sfcUrl);
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename });
  const script = compileScript(descriptor, { id: filename });
  const template = compileTemplate({
    source: descriptor.template?.content ?? "",
    filename,
    id: filename,
    compilerOptions: { bindingMetadata: script.bindings }
  });
  const js = ts.transpileModule(template.code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports: { render?: unknown } = {};
  new Function("require", "exports", js)((name: string) => {
    if (name === "vue") return Vue;
    throw new Error(`Unexpected template import: ${name}`);
  }, exports);
  component.render = exports.render;
  delete component.ssrRender;
}

attachClientRender(
  LedgerColumnSettings as unknown as Record<string, unknown>,
  new URL("./LedgerColumnSettings.vue", import.meta.url)
);
attachClientRender(
  JgLedgerTable as unknown as Record<string, unknown>,
  new URL("./JgLedgerTable.vue", import.meta.url)
);

type TestNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
};

const makeNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

const testRenderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent, anchor) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
    child.parent = parent;
    if (anchor) {
      const idx = parent.children.indexOf(anchor);
      if (idx !== -1) {
        parent.children.splice(idx, 0, child);
        return;
      }
    }
    parent.children.push(child);
  },
  remove: (child) => {
    if (!child) return;
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
      child.parent = null;
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
    target.children = [];
  },
  parentNode: (target) => target?.parent ?? null,
  nextSibling: (target) => {
    if (!target?.parent) return null;
    const siblings = target.parent.children;
    const idx = siblings.indexOf(target);
    return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1]! : null;
  },
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function collectText(node: TestNode): string {
  return [node.text, ...node.children.map(collectText)].filter(Boolean).join(" ");
}

function findNodes(node: TestNode, predicate: (item: TestNode) => boolean): TestNode[] {
  const hits = predicate(node) ? [node] : [];
  for (const child of node.children) {
    hits.push(...findNodes(child, predicate));
  }
  return hits;
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
    }
  };
}

function registerTDesignStubs(app: ReturnType<typeof testRenderer.createApp>) {
  app.provide(ssrContextKey, { modules: new Set() });
  const createStub = (name: string) =>
    defineComponent({
      name,
      inheritAttrs: false,
      setup(_props, { attrs, slots }) {
        return () =>
          h(name, attrs, [
            slots.default?.(),
            slots.content?.()
          ]);
      }
    });

  const TTableStub = defineComponent({
    name: "TTable",
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => {
        const data = (attrs.data as Record<string, unknown>[]) ?? [];
        const renderedSlots = Object.entries(slots).map(([slotName, slotFn]) =>
          h("div", { "data-table-slot": slotName }, slotFn?.({ row: data[0] ?? {}, rowIndex: 0 }))
        );
        return h("TTable", attrs, renderedSlots);
      };
    }
  });

  app.component("TTable", TTableStub);
  app.component("TButton", createStub("TButton"));
  app.component("TCheckbox", createStub("TCheckbox"));
  app.component("TInputNumber", createStub("TInputNumber"));
  app.component("TPopup", createStub("TPopup"));
  app.component("TRadioGroup", createStub("TRadioGroup"));
  app.component("TRadioButton", createStub("TRadioButton"));
}

const COLUMNS: JgLedgerColumnDefinition[] = [
  { key: "code", label: "编号", required: true, fixed: "left", defaultWidth: 150, cellRole: "code" },
  { key: "project", label: "项目名称", defaultWidth: 260, cellRole: "full-name" },
  { key: "summary", label: "申请事由", defaultWidth: 320, cellRole: "summary" },
  { key: "amount", label: "金额", defaultWidth: 160, cellRole: "money", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 120, cellRole: "actions" }
];

describe("JgLedgerTable", () => {
  it("wraps t-table in .jg-table-region with natural single-container scroll defaults (no cloned affix header/scrollbar), resizable, fixed layout, and forwards slots & attrs", async () => {
    const storage = createMemoryStorage();
    const prefs = useTablePreferences({
      pageId: "test-ledger",
      userId: "u1",
      columns: COLUMNS,
      storage
    });
    const onRowClick = vi.fn();

    const container = makeNode("root");
    const app = testRenderer.createApp({
      render: () =>
        h(
          JgLedgerTable,
          {
            data: [
              {
                id: "row-1",
                code: "PAY-001",
                project: "测试项目全称",
                summary:
                  "这是一个很长的事由说明文本，用于测试标准模式下三行截断以及全部展开模式下自动取消行数限制的完整显示能力。"
              }
            ],
            preferences: prefs,
            onRowClick
          },
          {
            "toolbar-left": () => h("span", { class: "custom-left" }, "共 1 条"),
            "toolbar-right": () => h("span", { class: "custom-right" }, "导出"),
            summary: ({ row }: { row: { summary: string } }) =>
              h(JgLedgerSummaryCell, { text: row.summary })
          }
        )
    });
    registerTDesignStubs(app);
    app.mount(container);
    await nextTick();

    const root = findNodes(container, (node) =>
      String(node.props.class ?? "").includes("jg-ledger-table")
    )[0];
    expect(root.props["data-density"]).toBe("standard");
    expect(root.props["data-scroll-mode"]).toBe("natural");
    expect(String(root.props.class ?? "")).toContain("jg-ledger-table--natural");

    const region = findNodes(container, (node) =>
      String(node.props.class ?? "").includes("jg-table-region")
    )[0];
    expect(region).toBeTruthy();

    const tTable = findNodes(container, (node) => node.tag === "TTable")[0];
    expect(tTable.props["table-layout"]).toBe("fixed");
    expect(tTable.props.resizable).toBe(true);
    expect(tTable.props["horizontal-scroll-affixed-bottom"]).toBe(false);
    expect(tTable.props["header-affixed-top"]).toBe(false);
    expect(tTable.props["max-height"]).toBeUndefined();
    const rowClickHandler = (tTable.props.onRowClick ??
      tTable.props["onRow-click"]) as (ctx: { row: { id: string } }) => void;
    rowClickHandler({ row: { id: "row-1" } });
    expect(onRowClick).toHaveBeenCalledWith({ row: { id: "row-1" } });

    expect(collectText(container)).toContain("共 1 条");
    expect(collectText(container)).toContain("导出");
    const leakedToolbarSlots = findNodes(
      tTable,
      (node) =>
        node.props["data-table-slot"] === "toolbar-left" ||
        node.props["data-table-slot"] === "toolbar-right"
    );
    expect(leakedToolbarSlots).toHaveLength(0);

    const summarySlot = findNodes(tTable, (node) => node.props["data-table-slot"] === "summary")[0];
    expect(summarySlot).toBeTruthy();
    expect(collectText(summarySlot)).toContain("展开全文");

    const densityGroup = findNodes(container, (node) => node.tag === "TRadioGroup")[0];
    (densityGroup.props.onChange as (val: string) => void)("expanded");
    await nextTick();

    expect(prefs.density.value).toBe("expanded");
    expect(root.props["data-density"]).toBe("expanded");
    const expandedSummaryText = findNodes(container, (node) =>
      String(node.props.class ?? "").includes("jg-cell-summary--expanded")
    );
    expect(expandedSummaryText.length).toBeGreaterThan(0);
    expect(collectText(container)).not.toContain("展开全文");

    const resizeHandler = (tTable.props.onColumnResizeChange ??
      tTable.props["onColumn-resize-change"]) as (ctx: { columnsWidth: Record<string, number> }) => void;
    resizeHandler({
      columnsWidth: { project: 420 }
    });
    expect(prefs.columnWidths.value.project).toBe(420);

    const sortHandler = (tTable.props.onSortChange ??
      tTable.props["onSort-change"]) as (sort: { sortBy: string; descending: boolean }) => void;
    sortHandler({
      sortBy: "amount",
      descending: true
    });
    expect(prefs.sort.value).toEqual({ key: "amount", direction: "desc" });
  });

  it("applies unified viewport maxHeight and sticky-header class in scrollMode='viewport' while honoring explicit maxHeight or height", async () => {
    const mountViewport = async (extraProps: Record<string, unknown> = {}) => {
      const container = makeNode("root");
      const app = testRenderer.createApp({
        render: () =>
          h(JgLedgerTable, {
            data: [{ id: "row-1", code: "HT-001" }],
            columns: [{ colKey: "code", title: "编号", width: 160 }],
            scrollMode: "viewport",
            ...extraProps
          })
      });
      registerTDesignStubs(app);
      app.mount(container);
      await nextTick();
      return container;
    };

    const defaultViewport = await mountViewport();
    const root = findNodes(defaultViewport, (node) =>
      String(node.props.class ?? "").includes("jg-ledger-table")
    )[0];
    const tTable = findNodes(defaultViewport, (node) => node.tag === "TTable")[0];
    expect(root.props["data-scroll-mode"]).toBe("viewport");
    expect(String(root.props.class ?? "")).toContain("jg-ledger-table--viewport");
    expect(tTable.props["header-affixed-top"]).toBe(false);
    expect(tTable.props["horizontal-scroll-affixed-bottom"]).toBe(false);
    expect(tTable.props["max-height"]).toBe(LEDGER_VIEWPORT_MAX_HEIGHT);

    const customMaxHeight = await mountViewport({ maxHeight: 520 });
    const tTableCustomMax = findNodes(customMaxHeight, (node) => node.tag === "TTable")[0];
    expect(tTableCustomMax.props["max-height"]).toBe(520);

    const customHeight = await mountViewport({ height: 600 });
    const tTableCustomHeight = findNodes(customHeight, (node) => node.tag === "TTable")[0];
    expect(tTableCustomHeight.props["max-height"]).toBeUndefined();
    expect(tTableCustomHeight.props.height).toBe(600);
  });

  it("allows single-cell expand/collapse in JgLedgerSummaryCell during standard density without bubbling click", async () => {
    const longText = "一二三四五六七八九十".repeat(6);
    const parentClick = vi.fn();
    const container = makeNode("root");
    const app = testRenderer.createApp({
      render: () =>
        h("div", { onClick: parentClick }, [
          h(JgLedgerSummaryCell, { text: longText })
        ])
    });
    app.mount(container);
    await nextTick();

    const toggleBtn = findNodes(
      container,
      (node) => node.props.class === "jg-ledger-summary-cell__toggle"
    )[0];
    expect(toggleBtn).toBeTruthy();
    expect(collectText(toggleBtn)).toBe("展开全文");

    const stopPropagation = vi.fn();
    (toggleBtn.props.onClick as (event: { stopPropagation: () => void }) => void)({
      stopPropagation
    });
    await nextTick();

    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(collectText(toggleBtn)).toBe("收起");
    const textDiv = findNodes(container, (node) =>
      String(node.props.class ?? "").includes("jg-cell-summary--expanded")
    )[0];
    expect(textDiv).toBeTruthy();
    expect(textDiv.props.title).toBe(longText);
  });

  it("explicitly forwards footData, loadingProps, tableContentWidth, rowAttributes, expand props, and table events to t-table", async () => {
    const footData = [{ code: "本页合计（1 笔）", amount: "¥12,345.67" }];
    const loadingProps = { delay: 200 };
    const rowAttributes = { "data-test-row": "yes" };
    const pagination = { current: 1, pageSize: 20, total: 1 };
    const scroll = { type: "virtual" as const, rowHeight: 42, bufferSize: 20, threshold: 60 };
    const onPageChange = vi.fn();
    const onSelectChange = vi.fn();
    const onExpandChange = vi.fn();
    const onActiveChange = vi.fn();

    const container = makeNode("root");
    const app = testRenderer.createApp({
      render: () =>
        h(JgLedgerTable, {
          data: [{ id: "row-1", code: "HT-001", amount: "¥12,345.67" }],
          columns: [
            { colKey: "code", title: "编号", width: 160 },
            { colKey: "amount", title: "金额", width: 160 }
          ],
          footData,
          footerAffixedBottom: true,
          loadingProps,
          tableContentWidth: "1430px",
          rowAttributes,
          rowClassName: "custom-row",
          pagination,
          scroll,
          maxHeight: 560,
          empty: "暂无台账记录",
          expandedRowKeys: ["row-1"],
          expandIcon: true,
          expandOnRowClick: false,
          ariaLabel: "合同台账表格",
          onPageChange,
          onSelectChange,
          onExpandChange,
          onActiveChange
        })
    });
    registerTDesignStubs(app);
    app.mount(container);
    await nextTick();

    const tTable = findNodes(container, (node) => node.tag === "TTable")[0];
    expect(tTable).toBeTruthy();
    expect(tTable.props["foot-data"]).toEqual(footData);
    expect(tTable.props["footer-affixed-bottom"]).toBe(true);
    expect(tTable.props["loading-props"]).toEqual(loadingProps);
    expect(tTable.props["table-content-width"]).toBe("1430px");
    expect(tTable.props["row-attributes"]).toEqual(rowAttributes);
    expect(tTable.props["row-class-name"]).toBe("custom-row");
    expect(tTable.props.pagination).toEqual(pagination);
    expect(tTable.props.scroll).toEqual(scroll);
    expect(tTable.props["max-height"]).toBe(560);
    expect(tTable.props.empty).toBe("暂无台账记录");
    expect(tTable.props["expanded-row-keys"]).toEqual(["row-1"]);
    expect(tTable.props["expand-icon"]).toBe(true);
    expect(tTable.props["expand-on-row-click"]).toBe(false);
    expect(tTable.props["aria-label"]).toBe("合同台账表格");

    const pageChangeHandler = (tTable.props.onPageChange ??
      tTable.props["onPage-change"]) as (pageInfo: { current: number }) => void;
    pageChangeHandler({ current: 2 });
    expect(onPageChange).toHaveBeenCalledWith({ current: 2 }, undefined);

    const selectChangeHandler = (tTable.props.onSelectChange ??
      tTable.props["onSelect-change"]) as (keys: Array<string | number>) => void;
    selectChangeHandler(["row-1"]);
    expect(onSelectChange).toHaveBeenCalledWith(["row-1"], undefined);

    const expandChangeHandler = (tTable.props.onExpandChange ??
      tTable.props["onExpand-change"]) as (keys: Array<string | number>) => void;
    expandChangeHandler(["row-1"]);
    expect(onExpandChange).toHaveBeenCalledWith(["row-1"], undefined);

    const activeChangeHandler = (tTable.props.onActiveChange ??
      tTable.props["onActive-change"]) as (keys: Array<string | number>) => void;
    activeChangeHandler(["row-1"]);
    expect(onActiveChange).toHaveBeenCalledWith(["row-1"], undefined);

    const sfcSource = readFileSync(
      fileURLToPath(new URL("./JgLedgerTable.vue", import.meta.url)),
      "utf8"
    );
    expect(sfcSource).not.toMatch(/v-bind\s*=/);
    expect(sfcSource).toContain(":deep(.t-table tfoot td)");
    expect(sfcSource).toContain('setAttribute("scope", th.colSpan > 1 ? "colgroup" : "col")');
    expect(sfcSource).toContain("--jg-color-bg-zebra");
    expect(sfcSource).toContain("--jg-color-bg-table-hover");
    expect(sfcSource).toContain("jg-ledger-table__row--keyboard-active");
    expect(sfcSource).toContain("useListKeyboardNav");
    expect(sfcSource).toContain("JgCopyText");
  });

  it("auto-attaches JgCopyText only for plain code/money columns without custom slots", async () => {
    const container = makeNode("root");
    const app = testRenderer.createApp({
      render: () =>
        h(
          JgLedgerTable,
          {
            data: [{ id: "r1", code: "HT-2026-001", amount: "¥100.00", remark: "备注" }],
            columns: [
              { colKey: "code", title: "合同编号", className: "jg-col-role--code" },
              { colKey: "amount", title: "金额", className: "jg-col-role--money" },
              { colKey: "remark", title: "备注" }
            ]
          },
          {
            amount: ({ row }: { row: { amount: string } }) => h("span", `自定义:${row.amount}`)
          }
        )
    });
    registerTDesignStubs(app);
    app.mount(container);
    await nextTick();

    const tTable = findNodes(container, (node) => node.tag === "TTable")[0];
    const resolvedCols = tTable.props.columns as Array<{ colKey: string; cell?: unknown }>;
    expect(typeof resolvedCols.find((c) => c.colKey === "code")?.cell).toBe("function");
    expect(resolvedCols.find((c) => c.colKey === "amount")?.cell).toBeUndefined();
    expect(resolvedCols.find((c) => c.colKey === "remark")?.cell).toBeUndefined();
  });

  it("aligns keyboard active row matching and Enter activation across client-side pagination and expanded rows", async () => {
    const sfcSource = readFileSync(
      fileURLToPath(new URL("./JgLedgerTable.vue", import.meta.url)),
      "utf8"
    );
    expect(sfcSource).toContain("slotNameSet.value.has(key)");
    expect(sfcSource).toContain('v-for="slotName in slotNames"');
    expect(sfcSource).toContain("t-table__expanded-row");
    expect(sfcSource).toContain("visibleKeyboardRows");

    const rows = [
      { id: "r1", code: "HT-001" },
      { id: "r2", code: "HT-002" },
      { id: "r3", code: "HT-003" },
      { id: "r4", code: "HT-004" }
    ];
    const onRowActivate = vi.fn();
    const keyListeners: Array<(event: KeyboardEvent) => void> = [];
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      addEventListener: (name: string, fn: (event: KeyboardEvent) => void) => {
        if (name === "keydown") keyListeners.push(fn);
      },
      removeEventListener: (name: string, fn: (event: KeyboardEvent) => void) => {
        if (name === "keydown") {
          const idx = keyListeners.indexOf(fn);
          if (idx >= 0) keyListeners.splice(idx, 1);
        }
      }
    };
    try {
      const container = makeNode("root");
      const app = testRenderer.createApp({
        render: () =>
          h(JgLedgerTable, {
            data: rows,
            columns: [{ colKey: "code", title: "编号", width: 160 }],
            pagination: { current: 2, pageSize: 2, total: 4 },
            onRowActivate
          })
      });
      registerTDesignStubs(app);
      app.mount(container);
      await nextTick();

      const region = findNodes(container, (node) =>
        String(node.props.class ?? "").includes("jg-table-region")
      )[0];
      (region.props.onPointerdown as () => void)?.();
      await nextTick();

      const dispatchKey = (key: string) => {
        for (const fn of [...keyListeners]) {
          fn({
            key,
            keyCode: 0,
            isComposing: false,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            shiftKey: false,
            target: null,
            preventDefault: vi.fn(),
            stopPropagation: vi.fn()
          } as unknown as KeyboardEvent);
        }
      };

      // First visible row on page 2 is rows[2] (HT-003)
      dispatchKey("j");
      await nextTick();
      const tTable = findNodes(container, (node) => node.tag === "TTable")[0];
      const rowClassFn = tTable.props["row-class-name"] as (ctx: { row: typeof rows[number]; rowIndex: number }) => string;
      expect(typeof rowClassFn).toBe("function");
      expect(rowClassFn({ row: rows[2], rowIndex: 0 })).toContain("jg-ledger-table__row--keyboard-active");
      expect(rowClassFn({ row: rows[0], rowIndex: 0 })).not.toContain("jg-ledger-table__row--keyboard-active");

      dispatchKey("Enter");
      expect(onRowActivate).toHaveBeenCalledWith({ row: rows[2], rowIndex: 2 });

      // Simulate page change callback with newDataSource (page 2 second row -> rows[3])
      const pageChangeHandler = (tTable.props.onPageChange ??
        tTable.props["onPage-change"]) as (info: { current: number; pageSize: number }, ds: typeof rows) => void;
      pageChangeHandler({ current: 2, pageSize: 2 }, [rows[2], rows[3]]);
      await nextTick();
      dispatchKey("j");
      dispatchKey("j");
      dispatchKey("Enter");
      expect(onRowActivate).toHaveBeenLastCalledWith({ row: rows[3], rowIndex: 3 });

      app.unmount();
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });
});
