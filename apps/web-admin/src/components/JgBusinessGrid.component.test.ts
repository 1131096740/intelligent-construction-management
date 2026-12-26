/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import {
  createRenderer,
  createSSRApp,
  defineComponent,
  h,
  nextTick,
  ref,
  type Component,
  type PropType,
  type Ref
} from "vue";
import { renderToString } from "vue/server-renderer";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyJgBusinessGridFill,
  applyJgBusinessGridPaste,
  clearJgBusinessGridRange,
  createJgBusinessGridTemplate,
  JG_BUSINESS_SEARCH_SELECT_EDITOR,
  serializeJgBusinessGridRange,
  type JgBusinessGridColumn,
  type JgBusinessGridLiveEdit,
  type JgBusinessGridRow
} from "./jg-business-grid.config";
import { createJgBusinessGridHistory } from "./jg-business-grid-history";
import {
  computeJgBusinessGridFillPreview,
  computeJgBusinessGridVirtualWindow,
  findNextEditableJgBusinessGridCell,
  normalizeJgBusinessGridRange
} from "./jg-business-grid-selection";

// Mock TDesign Input so mounted renderer tests get a real inspectable input element with focus/value/events.
const fakeActiveElement = { current: null as TestNode | null };

vi.mock("tdesign-vue-next", async () => {
  const vue = await import("vue");
  return {
    Input: vue.defineComponent({
      name: "TInput",
      props: {
        value: { type: [String, Number], default: "" },
        borderless: { type: Boolean, default: false },
        size: { type: String, default: "medium" }
      },
      emits: ["change"],
      setup(props, { emit, expose }) {
        const inputEl = vue.ref<TestNode | null>(null);
        expose({
          inputRef: inputEl,
          focus: () => {
            fakeActiveElement.current = inputEl.value;
          },
          blur: () => {
            if (fakeActiveElement.current === inputEl.value) fakeActiveElement.current = null;
          }
        });
        return () =>
          vue.h("div", { class: "t-input" }, [
            vue.h("input", {
              ref: inputEl,
              class: "t-input__inner",
              value: props.value,
              onInput: (e: { target?: { value?: string } }) => {
                emit("change", e.target?.value ?? "");
              }
            })
          ]);
      }
    })
  };
});

import JgBusinessGrid from "./JgBusinessGrid.vue";
import JgBusinessGridSelectEditor from "./JgBusinessGridSelectEditor.vue";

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
  JgBusinessGrid as unknown as Record<string, unknown>,
  new URL("./JgBusinessGrid.vue", import.meta.url)
);
attachClientRender(
  JgBusinessGridSelectEditor as unknown as Record<string, unknown>,
  new URL("./JgBusinessGridSelectEditor.vue", import.meta.url)
);

interface TestNode {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
  value: string;
  scrollTop: number;
  scrollLeft: number;
  clientHeight: number;
  clientWidth: number;
  focus: () => void;
  blur: () => void;
  setSelectionRange: () => void;
  closest: (selector: string) => TestNode | null;
  contains: (other: unknown) => boolean;
  querySelector: (selector: string) => TestNode | null;
  getAttribute: (name: string) => string | null;
}

function makeNode(tag: string, text = ""): TestNode {
  const node: TestNode = {
    tag,
    text,
    props: {},
    children: [],
    parent: null,
    value: "",
    scrollTop: 0,
    scrollLeft: 0,
    clientHeight: 400,
    clientWidth: 800,
    focus: () => {
      fakeActiveElement.current = node;
    },
    blur: () => {
      if (fakeActiveElement.current === node) fakeActiveElement.current = null;
    },
    setSelectionRange: () => undefined,
    closest: (selector: string) => {
      const parts = selector.split(",").map((s) => s.trim());
      let cur: TestNode | null = node;
      while (cur) {
        for (const p of parts) {
          if (p.startsWith(".") && String(cur.props.class ?? "").split(/\s+/).includes(p.slice(1))) {
            return cur;
          }
          if (cur.tag === p) return cur;
        }
        cur = cur.parent;
      }
      return null;
    },
    contains: (other: unknown) => {
      let cur = other as TestNode | null;
      while (cur) {
        if (cur === node) return true;
        cur = cur.parent;
      }
      return false;
    },
    querySelector: (selector: string) => findFirst(node, (n) => n.tag === selector),
    getAttribute: (name: string) => {
      const v = node.props[name];
      return v === undefined || v === null ? null : String(v);
    }
  };
  return node;
}

const renderer = createRenderer<TestNode, TestNode>({
  createElement: (tag) => makeNode(tag),
  createText: (text) => makeNode("#text", text),
  createComment: (text) => makeNode("#comment", text),
  setText: (node, text) => {
    node.text = text;
  },
  setElementText: (node, text) => {
    node.children = text ? [makeNode("#text", text)] : [];
  },
  patchProp: (el, key, _prev, next) => {
    el.props[key] = next;
    if (key === "value") el.value = String(next ?? "");
  },
  insert: (child, parent, anchor) => {
    child.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index >= 0) parent.children.splice(index, 0, child);
    else parent.children.push(child);
  },
  remove: (child) => {
    if (!child.parent) return;
    const index = child.parent.children.indexOf(child);
    if (index >= 0) child.parent.children.splice(index, 1);
    child.parent = null;
  },
  parentNode: (node) => node.parent,
  nextSibling: (node) => {
    if (!node.parent) return null;
    const idx = node.parent.children.indexOf(node);
    return idx >= 0 ? (node.parent.children[idx + 1] ?? null) : null;
  }
});

function findAll(root: TestNode, predicate: (node: TestNode) => boolean): TestNode[] {
  const out: TestNode[] = [];
  const visit = (node: TestNode) => {
    if (predicate(node)) out.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return out;
}

function findFirst(root: TestNode, predicate: (node: TestNode) => boolean): TestNode | null {
  return findAll(root, predicate)[0] ?? null;
}

function textContent(node: TestNode): string {
  if (node.tag === "#text") return node.text;
  return node.children.map(textContent).join("");
}

function invokeHandler(node: TestNode, propName: string, event: unknown) {
  const fn = node.props[propName] as ((ev: unknown) => unknown) | Array<(ev: unknown) => unknown> | undefined;
  if (!fn) return;
  if (Array.isArray(fn)) {
    for (const item of fn) item(event);
  } else {
    fn(event);
  }
}

function makeEvent(extra: Record<string, unknown> = {}) {
  let prevented = false;
  let stopped = false;
  return {
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
    get defaultPrevented() {
      return prevented;
    },
    get propagationStopped() {
      return stopped;
    },
    ...extra
  };
}

// Browser global stubs for mounted component tests
const windowListeners = new Map<string, Set<(e: unknown) => void>>();
const documentListeners = new Map<string, Set<(e: unknown) => void>>();

function emitWindowEvent(type: string, event: unknown) {
  for (const fn of windowListeners.get(type) ?? []) fn(event);
}

function emitDocumentEvent(type: string, event: unknown) {
  for (const fn of documentListeners.get(type) ?? []) fn(event);
}

beforeEach(() => {
  fakeActiveElement.current = null;
  windowListeners.clear();
  documentListeners.clear();
  vi.stubGlobal("window", {
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (e: unknown) => void) => {
      windowListeners.get(type)?.delete(fn);
    }
  });
  vi.stubGlobal("document", {
    get activeElement() {
      return fakeActiveElement.current;
    },
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      if (!documentListeners.has(type)) documentListeners.set(type, new Set());
      documentListeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (e: unknown) => void) => {
      documentListeners.get(type)?.delete(fn);
    }
  });
  vi.stubGlobal("Node", class {});
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("HTMLInputElement", class {});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

interface GridMountHandle {
  root: TestNode;
  source: Ref<JgBusinessGridRow[]>;
  updates: JgBusinessGridRow[][];
  liveEdits: Array<JgBusinessGridLiveEdit | null>;
  editorInputs: Array<{ pending: boolean; edited: boolean }>;
  focusedRows: number[];
  toggledRows: number[];
  pastedCells: Array<{ rowIndex: number; colIndex: number; cells: string[][] }>;
  gridApi: () => {
    focusCell: (rowIndex: number, prop: string, expectedClientKey?: string, edit?: boolean) => Promise<boolean>;
    editCell: (rowIndex: number, prop: string, expectedClientKey?: string) => Promise<boolean>;
    commitActiveEdit: () => Promise<void>;
    clipboardAnchor: () => { rowIndex: number; colIndex: number } | null;
    undo: () => boolean;
    redo: () => boolean;
  };
  cell: (rowIndex: number, colIndex: number) => TestNode;
  headerCell: (colIndex: number) => TestNode;
  editorHost: () => TestNode;
  editorInput: () => TestNode;
  unmount: () => void;
}

function mountGrid(options: {
  source: JgBusinessGridRow[];
  columns: JgBusinessGridColumn[];
  readonly?: boolean;
  expandPasteRows?: boolean;
  managedPaste?: boolean;
  rowSelectionKeyboard?: boolean;
  minHeight?: number;
}): GridMountHandle {
  const source = ref<JgBusinessGridRow[]>(options.source.map((r) => ({ ...r })));
  const updates: JgBusinessGridRow[][] = [];
  const liveEdits: Array<JgBusinessGridLiveEdit | null> = [];
  const editorInputs: Array<{ pending: boolean; edited: boolean }> = [];
  const focusedRows: number[] = [];
  const toggledRows: number[] = [];
  const pastedCells: Array<{ rowIndex: number; colIndex: number; cells: string[][] }> = [];
  const gridRef = ref<Record<string, unknown> | null>(null);

  const Host = defineComponent({
    setup() {
      return () =>
        h(JgBusinessGrid as unknown as Component, {
          ref: gridRef,
          source: source.value,
          columns: options.columns,
          readonly: options.readonly ?? false,
          expandPasteRows: options.expandPasteRows ?? false,
          managedPaste: options.managedPaste ?? false,
          rowSelectionKeyboard: options.rowSelectionKeyboard ?? false,
          minHeight: options.minHeight ?? 240,
          "onUpdate:source": (next: JgBusinessGridRow[]) => {
            updates.push(next);
            source.value = next;
          },
          "onLive-edit": (edit: JgBusinessGridLiveEdit | null) => liveEdits.push(edit),
          "onEditor-input": (state: { pending: boolean; edited: boolean }) => editorInputs.push(state),
          "onFocus-row": (idx: number) => focusedRows.push(idx),
          "onToggle-focused-row": (idx: number) => toggledRows.push(idx),
          "onPaste-cells": (payload: { rowIndex: number; colIndex: number; cells: string[][] }) =>
            pastedCells.push(payload)
        });
    }
  });

  const root = makeNode("root");
  const app = renderer.createApp(Host);
  app.provide(Vue.ssrContextKey, { modules: new Set() });
  app.component(
    "TSelect",
    defineComponent({
      name: "TSelect",
      props: {
        modelValue: { type: null as unknown as PropType<unknown>, default: undefined },
        options: { type: Array, default: () => [] },
        multiple: { type: Boolean, default: false },
        filterable: { type: Boolean, default: false }
      },
      emits: ["update:modelValue", "blur", "enter"],
      setup(props, { emit }) {
        return () =>
          h("div", {
            class: "t-select-stub",
            "data-options-count": (props.options as unknown[]).length,
            onSelectOption: (val: unknown) => emit("update:modelValue", val),
            onTriggerBlur: () => emit("blur"),
            onTriggerEnter: () => emit("enter")
          });
      }
    })
  );
  app.component(
    "TButton",
    defineComponent({
      name: "TButton",
      setup(_, { slots }) {
        return () => h("div", { class: "t-button-stub" }, slots.default?.());
      }
    })
  );
  app.mount(root);

  return {
    root,
    source,
    updates,
    liveEdits,
    editorInputs,
    focusedRows,
    toggledRows,
    pastedCells,
    gridApi: () => gridRef.value as unknown as ReturnType<GridMountHandle["gridApi"]>,
    cell: (rowIndex: number, colIndex: number) => {
      const found = findFirst(
        root,
        (n) =>
          n.props.role === "gridcell"
          && n.props["data-rgrow"] === rowIndex
          && n.props["data-rgcol"] === colIndex
      );
      if (!found) throw new Error(`Cell (${rowIndex}, ${colIndex}) not found`);
      return found;
    },
    headerCell: (colIndex: number) => {
      const found = findFirst(
        root,
        (n) => n.props.role === "columnheader" && n.props["data-rgcol"] === colIndex
      );
      if (!found) throw new Error(`Header cell ${colIndex} not found`);
      return found;
    },
    editorHost: () => {
      const found = findFirst(
        root,
        (n) =>
          String(n.props.class ?? "").includes("jg-business-grid__editor-proxy")
          || String(n.props.class ?? "").includes("jg-business-grid__editor--active")
      );
      if (!found) throw new Error("Editor host not found");
      return found;
    },
    editorInput: () => {
      const host = findFirst(
        root,
        (n) =>
          String(n.props.class ?? "").includes("jg-business-grid__editor-proxy")
          || String(n.props.class ?? "").includes("jg-business-grid__editor--active")
      );
      const input = host ? findFirst(host, (n) => n.tag === "input") : null;
      if (!input) throw new Error("Editor input not found");
      return input;
    },
    unmount: () => app.unmount()
  };
}

describe("JgBusinessGrid native architecture & governance", () => {
  it("contains zero RevoGrid imports or references and wires live-edit + commitActiveEdit across forms", () => {
    const gridSource = readFileSync(new URL("./JgBusinessGrid.vue", import.meta.url), "utf8");
    const configSource = readFileSync(new URL("./jg-business-grid.config.ts", import.meta.url), "utf8");
    const procurementSource = readFileSync(
      new URL("../pages/spot-procurement/components/ProcurementLineEditor.vue", import.meta.url),
      "utf8"
    );
    const generalSource = readFileSync(
      new URL("../pages/general-procurement/components/GeneralProcurementRequestGrid.vue", import.meta.url),
      "utf8"
    );

    for (const src of [gridSource, configSource, procurementSource, generalSource]) {
      expect(src).not.toContain("@revolist");
      expect(src).not.toContain("revo-grid");
      expect(src).not.toContain("revogr-edit");
      expect(src).not.toContain("VGridVueTemplate");
      expect(src).not.toContain("VGridVueEditor");
    }

    expect(gridSource).toContain("expandPasteRows: false");
    expect(gridSource).toContain('@paste.capture="onPaste"');
    expect(gridSource).toContain('"live-edit"');
    expect(gridSource).toContain("data-jg-edit-row");
    expect(gridSource).toContain("data-jg-edit-prop");
    expect(gridSource).toContain("commitActiveEdit");
    expect(procurementSource).toContain("expand-paste-rows");
    expect(procurementSource).toContain("createJgBusinessGridTemplate");
    expect(generalSource).toContain("createJgBusinessGridTemplate");

    const entryGrid = readFileSync(new URL("./BusinessEntryGrid.vue", import.meta.url), "utf8");
    expect(entryGrid).toContain('@live-edit="emit(\'live-edit\', $event)"');
    expect(entryGrid).toContain("defineExpose({ commitActiveEdit })");

    const expenseCreate = readFileSync(
      new URL("../pages/expense-claims/ExpenseClaimCreatePage.vue", import.meta.url),
      "utf8"
    );
    expect(expenseCreate).toContain("lineEditorRef.value?.commitActiveEdit?.()");
    expect(expenseCreate).toContain("applyJgBusinessGridLiveEdit");

    const expenseDraft = readFileSync(
      new URL("../pages/expense-claims/components/ExpenseClaimDraftEditView.vue", import.meta.url),
      "utf8"
    );
    expect(expenseDraft).toContain("申请合计金额（由明细自动汇总）");
    expect(expenseDraft).toContain("defineExpose({ commitActiveEdit })");

    const expenseDetail = readFileSync(
      new URL("../pages/expense-claims/ExpenseClaimDetailPage.vue", import.meta.url),
      "utf8"
    );
    expect(expenseDetail).toContain("draftEditViewRef.value?.commitActiveEdit?.()");

    const projectClose = readFileSync(
      new URL("../pages/projects/components/ProjectCloseProfitPanel.vue", import.meta.url),
      "utf8"
    );
    expect(projectClose).toContain("distributionGridRef.value?.commitActiveEdit?.()");
    expect(projectClose).toContain('@live-edit="distributionLiveEdit = $event"');
  });

  it("renders semantic ARIA grid markup in SSR without errors", async () => {
    const html = await renderToString(
      createSSRApp(JgBusinessGrid, {
        source: [{ materialName: "镀锌钢管", qty: "12" }],
        columns: [
          { prop: "materialName", name: "材料名称", pin: "colPinStart" },
          { prop: "qty", name: "数量" }
        ]
      })
    );
    expect(html).toContain('role="grid"');
    expect(html).toContain('role="columnheader"');
    expect(html).toContain('role="gridcell"');
    expect(html).toContain('data-rgrow="0"');
    expect(html).toContain('data-jg-prop="materialName"');
    expect(html).toContain("镀锌钢管");
  });
});

describe("JgBusinessGrid flagship Excel interactions", () => {
  const baseColumns: JgBusinessGridColumn[] = [
    { prop: "name", name: "材料名称", size: 150, pin: "colPinStart" },
    { prop: "spec", name: "规格型号", size: 140 },
    { prop: "qty", name: "数量", size: 100 },
    { prop: "total", name: "小计", size: 110, readonly: true, pin: "colPinEnd" }
  ];

  it("supports click selection, direct typing without dropping first char, live-edit, and Enter/Tab/Escape navigation", async () => {
    const g = mountGrid({
      source: [
        { clientRowKey: "r1", name: "钢筋", spec: "HRB400", qty: "10", total: "100" },
        { clientRowKey: "r2", name: "水泥", spec: "P.O42.5", qty: "20", total: "200" }
      ],
      columns: baseColumns
    });

    // 1. Click selects cell (0, 0)
    invokeHandler(g.cell(0, 0), "onMousedown", makeEvent({ button: 0, shiftKey: false, target: g.cell(0, 0) }));
    await nextTick();
    expect(g.focusedRows).toEqual([0]);
    expect(g.gridApi().clipboardAnchor()).toEqual({ rowIndex: 0, colIndex: 0 });
    expect(g.cell(0, 0).props["aria-selected"]).toBe(true);
    expect(g.editorHost().props["data-jg-editor"]).toBeUndefined();

    // 2. Direct printable typing enters edit mode immediately without preventDefault
    const keyEv = makeEvent({ key: "A", ctrlKey: false, metaKey: false, altKey: false, isComposing: false });
    invokeHandler(g.editorHost(), "onKeydownCapture", keyEv);
    await nextTick();
    expect(keyEv.defaultPrevented).toBe(false);
    expect(g.editorHost().props["data-jg-editor"]).toBe("true");
    // Simulate browser inserting "A" into input
    const input = g.editorInput();
    input.value = "A";
    invokeHandler(g.editorHost(), "onInputCapture", makeEvent({ target: input }));
    await nextTick();
    expect(g.liveEdits.at(-1)).toEqual({ rowIndex: 0, prop: "name", value: "A" });
    expect(g.editorInputs.at(-1)).toEqual({ pending: true, edited: true });

    // 3. Pressing Enter commits and advances down to row 1 same column in edit mode
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "Enter", shiftKey: false }));
    await nextTick();
    expect(g.source.value[0]?.name).toBe("A");
    expect(g.gridApi().clipboardAnchor()).toEqual({ rowIndex: 1, colIndex: 0 });
    expect(g.editorHost().props["data-jg-editor"]).toBe("true");
    expect(g.editorHost().props["data-jg-edit-row"]).toBe(1);

    // 4. Escape cancels edit without mutating row 1
    g.editorInput().value = "未保存放弃";
    invokeHandler(g.editorHost(), "onInputCapture", makeEvent({ target: g.editorInput() }));
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "Escape" }));
    await nextTick();
    expect(g.source.value[1]?.name).toBe("水泥");
    expect(g.editorHost().props["data-jg-editor"]).toBeUndefined();

    // 5. F2 enters edit mode keeping existing text, Tab commits and skips readonly col wrapping to next row!
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "F2" }));
    await nextTick();
    expect(g.editorHost().props["data-jg-editor"]).toBe("true");
    // Double-click (0, 2) qty, change to 99, press Tab -> skips readonly col 3 (total), wraps to (1, 0)!
    invokeHandler(g.cell(0, 2), "onDblclick", makeEvent({}));
    await nextTick();
    g.editorInput().value = "99";
    invokeHandler(g.editorHost(), "onInputCapture", makeEvent({ target: g.editorInput() }));
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "Tab", shiftKey: false }));
    await nextTick();
    expect(g.source.value[0]?.qty).toBe("99");
    expect(g.gridApi().clipboardAnchor()).toEqual({ rowIndex: 1, colIndex: 0 });

    g.unmount();
  });

  it("captures Chinese IME composition from first keystroke without dropping chars or emitting premature live-edit", async () => {
    const g = mountGrid({
      source: [{ name: "旧材料", spec: "", qty: "1", total: "10" }],
      columns: baseColumns
    });

    // Click cell (0, 0)
    invokeHandler(g.cell(0, 0), "onMousedown", makeEvent({ button: 0, target: g.cell(0, 0) }));
    await nextTick();

    // IME compositionstart fires on the already-focused proxy input
    invokeHandler(g.editorHost(), "onCompositionstartCapture", makeEvent({}));
    await nextTick();
    expect(g.editorHost().props["data-jg-editor"]).toBe("true");
    expect(g.editorInputs.at(-1)).toEqual({ pending: true, edited: false });

    // Intermediate pinyin input during composition must NOT emit live-edit or edited=true
    const input = g.editorInput();
    input.value = "gang'jin";
    invokeHandler(g.editorHost(), "onInputCapture", makeEvent({ target: input }));
    await nextTick();
    expect(g.liveEdits).toEqual([]);
    expect(g.editorInputs.at(-1)).toEqual({ pending: true, edited: false });

    // Enter while composing must NOT close/commit the editor
    const enterMidIme = makeEvent({ key: "Enter", isComposing: true });
    invokeHandler(g.editorHost(), "onKeydownCapture", enterMidIme);
    await nextTick();
    expect(g.editorHost().props["data-jg-editor"]).toBe("true");
    expect(g.source.value[0]?.name).toBe("旧材料");

    // compositionend finalizes "镀锌方管"
    input.value = "镀锌方管";
    invokeHandler(g.editorHost(), "onCompositionendCapture", makeEvent({ target: input }));
    await nextTick();
    expect(g.liveEdits.at(-1)).toEqual({ rowIndex: 0, prop: "name", value: "镀锌方管" });
    expect(g.editorInputs.at(-1)).toEqual({ pending: true, edited: true });

    // commitActiveEdit commits synchronously
    await g.gridApi().commitActiveEdit();
    expect(g.source.value[0]?.name).toBe("镀锌方管");
    expect(g.editorHost().props["data-jg-editor"]).toBeUndefined();

    // Regression: compositionstart must preserve DOM input value & focusout must reset composing so Escape/Enter never lock
    invokeHandler(g.cell(0, 0), "onDblclick", makeEvent({}));
    await nextTick();
    expect(g.editorInput().value).toBe("镀锌方管");
    invokeHandler(g.editorHost(), "onCompositionstartCapture", makeEvent({}));
    expect(g.editorInput().value).toBe("镀锌方管");
    // Simulate focus leaving mid-composition without compositionend
    invokeHandler(g.editorHost(), "onFocusout", makeEvent({ relatedTarget: null }));
    await nextTick();
    expect(g.editorHost().props["data-jg-editor"]).toBeUndefined();
    // Re-opening editor and pressing Escape must work immediately (composing was reset)
    invokeHandler(g.cell(0, 0), "onDblclick", makeEvent({}));
    await nextTick();
    expect(g.editorHost().props["data-jg-editor"]).toBe("true");
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "Escape" }));
    await nextTick();
    expect(g.editorHost().props["data-jg-editor"]).toBeUndefined();

    g.unmount();
  });

  it("unconditionally intercepts Ctrl/Cmd+Z and Ctrl/Cmd+Y/Shift+Z in navigation mode even when stack is empty so redo stays intact", async () => {
    const g = mountGrid({
      source: [
        { name: "初始材料", spec: "S1", qty: "1", total: "10" }
      ],
      columns: baseColumns
    });

    // Click (0, 0) and Delete to create 1 undo entry
    invokeHandler(g.cell(0, 0), "onMousedown", makeEvent({ button: 0, target: g.cell(0, 0) }));
    emitWindowEvent("mouseup", makeEvent({}));
    await nextTick();
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "Delete" }));
    await nextTick();
    expect(g.source.value[0]?.name).toBe("");

    // First Ctrl+Z undoes back to "初始材料" (stack is now empty)
    const undo1 = makeEvent({ key: "z", ctrlKey: true, shiftKey: false });
    invokeHandler(g.editorHost(), "onKeydownCapture", undo1);
    await nextTick();
    expect(undo1.defaultPrevented).toBe(true);
    expect(undo1.propagationStopped).toBe(true);
    expect(g.source.value[0]?.name).toBe("初始材料");

    // Extra Ctrl+Z when undo stack is empty MUST still preventDefault & stopPropagation and MUST NOT open editor!
    const extraUndo = makeEvent({ key: "z", ctrlKey: true, shiftKey: false });
    invokeHandler(g.editorHost(), "onKeydownCapture", extraUndo);
    await nextTick();
    expect(extraUndo.defaultPrevented).toBe(true);
    expect(extraUndo.propagationStopped).toBe(true);
    expect(g.editorHost().props["data-jg-editor"]).toBeUndefined();

    // Subsequent Ctrl+Y redoes cleanly!
    const redo1 = makeEvent({ key: "y", ctrlKey: true, shiftKey: false });
    invokeHandler(g.editorHost(), "onKeydownCapture", redo1);
    await nextTick();
    expect(redo1.defaultPrevented).toBe(true);
    expect(redo1.propagationStopped).toBe(true);
    expect(g.source.value[0]?.name).toBe("");

    // Extra Cmd+Shift+Z when redo stack is empty MUST also preventDefault & stopPropagation
    const extraRedo = makeEvent({ key: "z", metaKey: true, shiftKey: true });
    invokeHandler(g.editorHost(), "onKeydownCapture", extraRedo);
    await nextTick();
    expect(extraRedo.defaultPrevented).toBe(true);
    expect(extraRedo.propagationStopped).toBe(true);
    expect(g.editorHost().props["data-jg-editor"]).toBeUndefined();

    // Undo again and verify Cmd+Shift+Z redoes cleanly after extra empty-stack undo
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "z", metaKey: true, shiftKey: false }));
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "z", metaKey: true, shiftKey: false }));
    await nextTick();
    expect(g.source.value[0]?.name).toBe("初始材料");
    expect(g.editorHost().props["data-jg-editor"]).toBeUndefined();

    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "z", metaKey: true, shiftKey: true }));
    await nextTick();
    expect(g.source.value[0]?.name).toBe("");

    g.unmount();
  });

  it("supports Shift+Arrow & mouse drag range selection, Delete range clear, Shift+Space row toggle, and multi-step Ctrl+Z/Ctrl+Y undo/redo", async () => {
    const g = mountGrid({
      source: [
        { name: "甲", spec: "S1", qty: "1", total: "10" },
        { name: "乙", spec: "S2", qty: "2", total: "20" },
        { name: "丙", spec: "S3", qty: "3", total: "30" }
      ],
      columns: baseColumns,
      rowSelectionKeyboard: true
    });

    // Click (0, 0), Shift+ArrowDown, Shift+ArrowRight -> selects (0..1, 0..1)
    invokeHandler(g.cell(0, 0), "onMousedown", makeEvent({ button: 0, target: g.cell(0, 0) }));
    emitWindowEvent("mouseup", makeEvent({}));
    await nextTick();
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "ArrowDown", shiftKey: true }));
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "ArrowRight", shiftKey: true }));
    await nextTick();
    expect(g.cell(0, 0).props["aria-selected"]).toBe(true);
    expect(g.cell(1, 1).props["aria-selected"]).toBe(true);
    expect(g.cell(2, 0).props["aria-selected"]).toBe(false);

    // Delete clears all 4 editable cells in ONE atomic undo step
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "Delete" }));
    await nextTick();
    expect(g.source.value[0]).toMatchObject({ name: "", spec: "", qty: "1", total: "10" });
    expect(g.source.value[1]).toMatchObject({ name: "", spec: "", qty: "2", total: "20" });

    // Ctrl+Z restores all 4 cells in ONE undo step!
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "z", ctrlKey: true, shiftKey: false }));
    await nextTick();
    expect(g.source.value[0]).toMatchObject({ name: "甲", spec: "S1" });
    expect(g.source.value[1]).toMatchObject({ name: "乙", spec: "S2" });

    // Ctrl+Y re-applies the clear!
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "y", ctrlKey: true }));
    await nextTick();
    expect(g.source.value[0]).toMatchObject({ name: "", spec: "" });
    expect(g.source.value[1]).toMatchObject({ name: "", spec: "" });

    // Cmd+Shift+Z also redoes after another undo
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "z", metaKey: true, shiftKey: false }));
    await nextTick();
    expect(g.source.value[0]?.name).toBe("甲");
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "z", metaKey: true, shiftKey: true }));
    await nextTick();
    expect(g.source.value[0]?.name).toBe("");

    // Shift+Space emits toggle-focused-row
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: " ", shiftKey: true }));
    expect(g.toggledRows).toEqual([0]);

    // Mouse click-drag selects (1, 1) to (2, 2)
    invokeHandler(g.cell(1, 1), "onMousedown", makeEvent({ button: 0, target: g.cell(1, 1) }));
    invokeHandler(g.cell(2, 2), "onMouseenter", makeEvent({}));
    emitWindowEvent("mouseup", makeEvent({}));
    await nextTick();
    expect(g.cell(1, 1).props["aria-selected"]).toBe(true);
    expect(g.cell(2, 2).props["aria-selected"]).toBe(true);
    expect(g.cell(0, 0).props["aria-selected"]).toBe(false);

    g.unmount();
  });

  it("copies selected range as TSV and pastes multi-cell TSV with auto row expansion and managedPaste", async () => {
    const g = mountGrid({
      source: [{ name: "初始", spec: "A", qty: "1", total: "10" }],
      columns: baseColumns,
      expandPasteRows: true
    });

    // Select (0, 0)..(0, 2) and copy as TSV
    invokeHandler(g.cell(0, 0), "onMousedown", makeEvent({ button: 0, target: g.cell(0, 0) }));
    invokeHandler(g.cell(0, 2), "onMouseenter", makeEvent({}));
    emitWindowEvent("mouseup", makeEvent({}));
    await nextTick();

    let copiedText = "";
    const section = findFirst(g.root, (n) => n.tag === "section")!;
    invokeHandler(section, "onCopyCapture", makeEvent({
      clipboardData: { setData: (_type: string, data: string) => { copiedText = data; } }
    }));
    expect(copiedText).toBe("初始\tA\t1");

    // Paste 3 rows of TSV -> expands source from 1 row to 3 rows, stops before readonly col 3
    invokeHandler(g.cell(0, 0), "onMousedown", makeEvent({ button: 0, target: g.cell(0, 0) }));
    emitWindowEvent("mouseup", makeEvent({}));
    await nextTick();
    invokeHandler(section, "onPasteCapture", makeEvent({
      clipboardData: {
        getData: () => "砂子\t中砂\t2.5\tIGNORED\n水泥\t42.5\t10\tIGNORED\n石子\t碎石\t5\tIGNORED"
      }
    }));
    await nextTick();
    expect(g.source.value).toHaveLength(3);
    expect(g.source.value[0]).toMatchObject({ name: "砂子", spec: "中砂", qty: "2.5", total: "10" });
    expect(g.source.value[1]).toMatchObject({ name: "水泥", spec: "42.5", qty: "10", total: "" });
    expect(g.source.value[2]).toMatchObject({ name: "石子", spec: "碎石", qty: "5", total: "" });

    // Undo restores the original 1 row!
    expect(g.gridApi().undo()).toBe(true);
    await nextTick();
    expect(g.source.value).toHaveLength(1);
    expect(g.source.value[0]?.name).toBe("初始");
    g.unmount();

    // Managed paste mode emits paste-cells instead of mutating source directly
    const managed = mountGrid({
      source: [{ name: "原项", spec: "", qty: "", total: "" }],
      columns: baseColumns,
      managedPaste: true
    });
    invokeHandler(managed.cell(0, 0), "onMousedown", makeEvent({ button: 0, target: managed.cell(0, 0) }));
    emitWindowEvent("mouseup", makeEvent({}));
    await nextTick();
    const managedSection = findFirst(managed.root, (n) => n.tag === "section")!;
    invokeHandler(managedSection, "onPasteCapture", makeEvent({
      clipboardData: { getData: () => "甲\t规格甲\n乙\t规格乙" }
    }));
    expect(managed.pastedCells).toEqual([{
      rowIndex: 0,
      colIndex: 0,
      cells: [["甲", "规格甲"], ["乙", "规格乙"]]
    }]);
    managed.unmount();
  });

  it("supports bottom-right drag fill handle (vertical arithmetic/copy & horizontal fill) in one atomic undo step", async () => {
    const g = mountGrid({
      source: [
        { name: "钢筋", spec: "DN20", qty: "10", total: "100" },
        { name: "水泥", spec: "DN25", qty: "20", total: "200" },
        { name: "", spec: "", qty: "", total: "300" },
        { name: "", spec: "", qty: "", total: "400" }
      ],
      columns: baseColumns
    });

    // Select (0, 2)..(1, 2) [10, 20], drag fill handle down to (3, 2) -> fills 30, 40!
    invokeHandler(g.cell(0, 2), "onMousedown", makeEvent({ button: 0, target: g.cell(0, 2) }));
    invokeHandler(g.cell(1, 2), "onMouseenter", makeEvent({}));
    emitWindowEvent("mouseup", makeEvent({}));
    await nextTick();

    const fillHandle = findFirst(g.cell(1, 2), (n) => n.props["data-jg-fill-handle"] === "true");
    expect(fillHandle).not.toBeNull();
    invokeHandler(fillHandle!, "onMousedown", makeEvent({ button: 0 }));
    invokeHandler(g.cell(3, 2), "onMouseenter", makeEvent({}));
    await nextTick();
    expect(String(g.cell(3, 2).props.class)).toContain("jg-business-grid__cell--fill-preview");

    emitWindowEvent("mouseup", makeEvent({}));
    await nextTick();
    expect(g.source.value.map((r) => r.qty)).toEqual(["10", "20", "30", "40"]);

    // One Ctrl+Z undoes the entire drag fill!
    expect(g.gridApi().undo()).toBe(true);
    await nextTick();
    expect(g.source.value.map((r) => r.qty)).toEqual(["10", "20", "", ""]);

    g.unmount();
  });

  it("supports searchable select editor, pinned columns, column drag resize, inline errors, and editCell jump", async () => {
    const columns: JgBusinessGridColumn[] = [
      {
        prop: "companyId",
        name: "承担公司",
        size: 160,
        pin: "colPinStart",
        editor: JG_BUSINESS_SEARCH_SELECT_EDITOR,
        businessSelectOptions: [
          { label: "我方一公司", value: "c1" },
          { label: "我方二公司", value: "c2" }
        ]
      },
      {
        prop: "amount",
        name: "金额",
        size: 120,
        cellProperties: ({ rowIndex }) =>
          rowIndex === 0
            ? {
                className: "business-entry-grid__cell--error",
                "aria-invalid": "true",
                "data-cell-error": "0:amount",
                title: "金额最多4位小数"
              }
            : undefined
      },
      {
        prop: "actions",
        name: "操作",
        size: 100,
        readonly: true,
        pin: "colPinEnd",
        cellTemplate: createJgBusinessGridTemplate(
          defineComponent({
            props: { rowIndex: { type: Number, default: 0 } },
            setup(props) {
              return () => h("span", { class: "custom-action-cell" }, `行${props.rowIndex + 1}`);
            }
          })
        )
      }
    ];

    const g = mountGrid({
      source: [{ clientRowKey: "row-a", companyId: "我方一公司", amount: "1.23456" }],
      columns
    });

    // Pinned column styles and edge classes
    expect(String(g.headerCell(0).props.class)).toContain("jg-business-grid__cell--pin-start-edge");
    expect(String(g.headerCell(2).props.class)).toContain("jg-business-grid__cell--pin-end-edge");
    expect((g.headerCell(0).props.style as Record<string, string>).left).toBe("0px");
    expect((g.headerCell(2).props.style as Record<string, string>).right).toBe("0px");

    // Inline error attributes
    expect(g.cell(0, 1).props["aria-invalid"]).toBe("true");
    expect(g.cell(0, 1).props["data-cell-error"]).toBe("0:amount");
    expect(g.cell(0, 1).props.title).toBe("金额最多4位小数");
    expect(String(g.cell(0, 1).props.class)).toContain("business-entry-grid__cell--error");

    // Custom cellTemplate rendered
    expect(textContent(g.cell(0, 2))).toContain("行1");

    // Column width drag resize (clamped to [64, 600])
    const resizeHandle = findFirst(g.headerCell(1), (n) => n.props["data-jg-resize-handle"] === "true")!;
    invokeHandler(resizeHandle, "onMousedown", makeEvent({ clientX: 200 }));
    emitWindowEvent("mousemove", makeEvent({ clientX: 280 }));
    await nextTick();
    expect((g.headerCell(1).props.style as Record<string, string>).width).toBe("200px");
    emitWindowEvent("mousemove", makeEvent({ clientX: 10 }));
    await nextTick();
    expect((g.headerCell(1).props.style as Record<string, string>).width).toBe("64px");
    emitWindowEvent("mouseup", makeEvent({}));

    // editCell jump-to-error with expectedClientKey validation
    expect(await g.gridApi().editCell(0, "amount", "wrong-key")).toBe(false);
    expect(await g.gridApi().editCell(0, "amount", "row-a")).toBe(true);
    expect(g.editorHost().props["data-jg-editor"]).toBe("true");
    expect(g.editorHost().props["data-jg-edit-prop"]).toBe("amount");
    await g.gridApi().commitActiveEdit();

    // Searchable select editor opens and commits label value
    expect(await g.gridApi().editCell(0, "companyId")).toBe(true);
    const selectStub = findFirst(g.root, (n) => String(n.props.class ?? "").includes("t-select-stub"));
    expect(selectStub).not.toBeNull();
    expect(selectStub!.props["data-options-count"]).toBe(2);
    invokeHandler(selectStub!, "onSelectOption", "c2");
    await nextTick();
    expect(g.source.value[0]?.companyId).toBe("我方二公司");

    g.unmount();
  });

  it("renders all rows when <= 80 and automatically virtualizes 2,000 rows cleanly with editCell jump", async () => {
    const small = mountGrid({
      source: Array.from({ length: 80 }, (_, i) => ({ name: `材料-${i + 1}`, qty: String(i + 1) })),
      columns: [
        { prop: "name", name: "材料名称" },
        { prop: "qty", name: "数量" }
      ]
    });
    const smallBody = findFirst(small.root, (n) => n.props["data-jg-virtualized"] !== undefined)!;
    expect(smallBody.props["data-jg-virtualized"]).toBe("false");
    const smallRows = findAll(smallBody, (n) => n.props.role === "row");
    expect(smallRows).toHaveLength(80);
    small.unmount();

    const largeSource = Array.from({ length: 2000 }, (_, i) => ({
      clientRowKey: `k-${i}`,
      name: `大表材料-${i + 1}`,
      qty: String(i + 1)
    }));
    const large = mountGrid({
      source: largeSource,
      columns: [
        { prop: "name", name: "材料名称" },
        { prop: "qty", name: "数量" }
      ]
    });
    const largeBody = findFirst(large.root, (n) => n.props["data-jg-virtualized"] !== undefined)!;
    expect(largeBody.props["data-jg-virtualized"]).toBe("true");
    const renderedRows = findAll(largeBody, (n) => n.props.role === "row");
    expect(renderedRows.length).toBeGreaterThan(10);
    expect(renderedRows.length).toBeLessThan(60);

    // Jumping directly to row 1500 updates virtual window and opens editor immediately!
    expect(await large.gridApi().editCell(1500, "name", "k-1500")).toBe(true);
    expect(large.cell(1500, 0)).toBeTruthy();
    expect(textContent(large.cell(1500, 0))).toBe("大表材料-1501");
    expect(large.editorHost().props["data-jg-edit-row"]).toBe(1500);
    large.unmount();
  });

  it("prevents stale select label from leaking into next typed cell, dismisses single-select on outside click, avoids aria-hidden on focused proxy, and handles readonly/reverse paste cleanly", async () => {
    const columns: JgBusinessGridColumn[] = [
      { prop: "locked", name: "选择", size: 60, readonly: true },
      {
        prop: "companyId",
        name: "承担公司",
        size: 160,
        editor: JG_BUSINESS_SEARCH_SELECT_EDITOR,
        businessSelectOptions: [
          { label: "我方一公司", value: "c1" },
          { label: "我方二公司", value: "c2" }
        ]
      },
      { prop: "qty", name: "数量", size: 100 },
      { prop: "note", name: "备注", size: 120 }
    ];

    const g = mountGrid({
      source: [
        { locked: "1", companyId: "我方一公司", qty: "10", note: "A" },
        { locked: "2", companyId: "我方二公司", qty: "20", note: "B" }
      ],
      columns,
      expandPasteRows: true
    });

    // Regression #3: proxy container must NOT set aria-hidden="true" while hosting focused proxy input
    invokeHandler(g.cell(0, 2), "onMousedown", makeEvent({ button: 0, target: g.cell(0, 2) }));
    emitWindowEvent("mouseup", makeEvent({}));
    await nextTick();
    expect(g.editorHost().props["aria-hidden"]).toBeUndefined();

    // Regression #1: select-pick -> auto-advance to next text cell -> direct typing "5" must yield "5", NOT "我方一公司5"
    expect(await g.gridApi().editCell(0, "companyId")).toBe(true);
    await nextTick();
    expect(g.editorInput().value).toBe("");
    const selectStub = findFirst(g.root, (n) => String(n.props.class ?? "").includes("t-select-stub"))!;
    invokeHandler(selectStub, "onSelectOption", "c2");
    await nextTick();
    expect(g.source.value[0]?.companyId).toBe("我方二公司");
    expect(g.gridApi().clipboardAnchor()).toEqual({ rowIndex: 0, colIndex: 2 });
    expect(g.editorInput().value).toBe("");

    // Direct type "5" on the auto-advanced text cell
    invokeHandler(g.editorHost(), "onKeydownCapture", makeEvent({ key: "5", ctrlKey: false, metaKey: false, altKey: false }));
    await nextTick();
    expect(g.editorInput().value).toBe("");
    g.editorInput().value = `${g.editorInput().value}5`;
    invokeHandler(g.editorHost(), "onInputCapture", makeEvent({ target: g.editorInput() }));
    await g.gridApi().commitActiveEdit();
    expect(g.source.value[0]?.qty).toBe("5");

    // Regression #2: single-select stays open on popup mousedown, closes cleanly on outside document mousedown
    expect(await g.gridApi().editCell(0, "companyId")).toBe(true);
    await nextTick();
    expect(findFirst(g.root, (n) => String(n.props.class ?? "").includes("t-select-stub"))).not.toBeNull();
    const popupTarget = makeNode("div");
    popupTarget.props.class = "t-popup";
    emitDocumentEvent("mousedown", makeEvent({ target: popupTarget }));
    await nextTick();
    expect(findFirst(g.root, (n) => String(n.props.class ?? "").includes("t-select-stub"))).not.toBeNull();

    const outsideTarget = makeNode("div");
    outsideTarget.props.class = "outside-panel";
    emitDocumentEvent("mousedown", makeEvent({ target: outsideTarget }));
    await nextTick();
    expect(findFirst(g.root, (n) => String(n.props.class ?? "").includes("t-select-stub"))).toBeNull();

    // Regression #4a: pasting multi-row TSV when focused on readonly col 0 must NOT append blank rows
    invokeHandler(g.cell(0, 0), "onMousedown", makeEvent({ button: 0, target: g.cell(0, 0) }));
    emitWindowEvent("mouseup", makeEvent({}));
    await nextTick();
    const section = findFirst(g.root, (n) => n.tag === "section")!;
    invokeHandler(section, "onPasteCapture", makeEvent({
      clipboardData: { getData: () => "X\tY\nZ\tW\nP\tQ" }
    }));
    await nextTick();
    expect(g.source.value).toHaveLength(2);
    expect(g.source.value[0]?.locked).toBe("1");

    // Regression #4b: reverse-dragged selection (1, 3) up-left to (0, 2) anchors multi-cell paste at top-left (0, 2)
    invokeHandler(g.cell(1, 3), "onMousedown", makeEvent({ button: 0, target: g.cell(1, 3) }));
    invokeHandler(g.cell(0, 2), "onMouseenter", makeEvent({}));
    emitWindowEvent("mouseup", makeEvent({}));
    await nextTick();
    invokeHandler(section, "onPasteCapture", makeEvent({
      clipboardData: { getData: () => "11\tN1\n22\tN2" }
    }));
    await nextTick();
    expect(g.source.value[0]).toMatchObject({ qty: "11", note: "N1" });
    expect(g.source.value[1]).toMatchObject({ qty: "22", note: "N2" });

    g.unmount();
  });
});

describe("JgBusinessGrid pure helpers (history, selection, fill, virtualization)", () => {
  it("caps undo/redo history stack at 50 steps and clears redo on new edit", () => {
    const history = createJgBusinessGridHistory(50);
    for (let i = 0; i < 60; i += 1) {
      history.push([{ name: `v${i}` }]);
    }
    let undoCount = 0;
    let current: JgBusinessGridRow[] = [{ name: "v60" }];
    while (history.canUndo()) {
      const prev = history.undo(current);
      expect(prev).not.toBeNull();
      current = prev!;
      undoCount += 1;
    }
    expect(undoCount).toBe(50);
    expect(current).toEqual([{ name: "v10" }]);
    expect(history.canRedo()).toBe(true);
    history.push(current);
    expect(history.canRedo()).toBe(false);
  });

  it("computes range normalization, TSV serialization, range clear, fill preview, and virtualization window accurately", () => {
    const range = normalizeJgBusinessGridRange({ rowIndex: 2, colIndex: 3 }, { rowIndex: 0, colIndex: 1 });
    expect(range).toEqual({ minRow: 0, maxRow: 2, minCol: 1, maxCol: 3 });

    const cols: JgBusinessGridColumn[] = [
      { prop: "a", name: "A" },
      { prop: "b", name: "B" },
      { prop: "c", name: "C", readonly: true }
    ];
    const rows: JgBusinessGridRow[] = [
      { a: "1", b: "甲", c: "锁定1" },
      { a: "2", b: "乙", c: "锁定2" },
      { a: "", b: "", c: "锁定3" }
    ];
    expect(serializeJgBusinessGridRange(rows, cols, { minRow: 0, maxRow: 1, minCol: 0, maxCol: 2 }))
      .toBe("1\t甲\t锁定1\n2\t乙\t锁定2");

    const cleared = clearJgBusinessGridRange(
      rows,
      cols,
      { minRow: 0, maxRow: 1, minCol: 0, maxCol: 2 },
      (_r, c) => !cols[c]?.readonly
    );
    expect(cleared.changed).toBe(true);
    expect(cleared.rows[0]).toEqual({ a: "", b: "", c: "锁定1" });

    // Single value paste over multi-cell range fills all editable cells
    const singleFillPaste = applyJgBusinessGridPaste(
      rows,
      cols,
      { rowIndex: 0, colIndex: 0 },
      [["统一"]],
      (_r, c) => !cols[c]?.readonly,
      { selectionRange: { minRow: 0, maxRow: 1, minCol: 0, maxCol: 2 } }
    );
    expect(singleFillPaste.rows[0]).toEqual({ a: "统一", b: "统一", c: "锁定1" });
    expect(singleFillPaste.rows[1]).toEqual({ a: "统一", b: "统一", c: "锁定2" });

    // Horizontal drag fill preview & execution
    const hPreview = computeJgBusinessGridFillPreview(
      { minRow: 0, maxRow: 0, minCol: 0, maxCol: 0 },
      { rowIndex: 0, colIndex: 2 }
    );
    expect(hPreview?.axis).toBe("horizontal");
    const hFilled = applyJgBusinessGridFill(
      rows,
      cols,
      { minRow: 0, maxRow: 0, minCol: 0, maxCol: 0 },
      hPreview!.targetRange,
      "horizontal",
      (_r, c) => !cols[c]?.readonly
    );
    expect(hFilled.rows[0]).toEqual({ a: "1", b: "1", c: "锁定1" });

    // Editable cell tab wrapping
    expect(
      findNextEditableJgBusinessGridCell({ rowIndex: 0, colIndex: 1 }, 1, 3, 3, (_r, c) => c !== 2)
    ).toEqual({ rowIndex: 1, colIndex: 0 });
    expect(
      findNextEditableJgBusinessGridCell({ rowIndex: 1, colIndex: 0 }, -1, 3, 3, (_r, c) => c !== 2)
    ).toEqual({ rowIndex: 0, colIndex: 1 });

    // Virtualization window math
    const win = computeJgBusinessGridVirtualWindow({
      totalRows: 2000,
      scrollTop: 4000,
      viewportHeight: 400
    });
    expect(win.virtualized).toBe(true);
    expect(win.startIndex).toBe(88);
    expect(win.endIndex).toBe(122);
    expect(win.topSpacerHeight).toBe(88 * 40);
    expect(win.bottomSpacerHeight).toBe((1999 - 122) * 40);
  });
});
