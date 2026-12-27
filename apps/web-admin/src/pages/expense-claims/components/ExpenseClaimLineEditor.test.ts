import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, createSSRApp, defineComponent, h, nextTick, ref } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import * as sharedDomain from "@jiangkong/shared-domain";
import type { BusinessEntrySceneDefinition } from "@jiangkong/shared-domain";
import ExpenseClaimLineEditor, { type ExpenseClaimLineDraft } from "./ExpenseClaimLineEditor.vue";

const definition: BusinessEntrySceneDefinition = {
  key: "expense_claim.line",
  name: "费用报销明细",
  version: 1,
  fields: []
} as unknown as BusinessEntrySceneDefinition;

function makeLine(overrides: Partial<ExpenseClaimLineDraft> = {}): ExpenseClaimLineDraft {
  return {
    expenseCategory: "",
    occurredOn: "2026-12-15",
    purpose: "",
    quantity: "",
    receiptCount: "1",
    amountYuan: "",
    evidenceType: "invoice",
    noEvidenceReason: "",
    remark: "",
    ...overrides
  };
}

describe("ExpenseClaimLineEditor mobile card inputs", () => {
  it("invokes update:modelValue when mobile card TInput/TSelect emits change", async () => {
    const lines = ref<ExpenseClaimLineDraft[]>([makeLine()]);
    const capturedInputs: Array<{
      placeholder: string;
      type: string;
      onChange?: (val: unknown) => void;
      onUpdateModelValue?: (val: unknown) => void;
    }> = [];
    const capturedSelects: Array<{
      onChange?: (val: unknown) => void;
    }> = [];
    const capturedDatePickers: Array<{
      value: string;
      onChange?: (val: unknown) => void;
    }> = [];

    const app = createSSRApp({
      setup() {
        return () =>
          h(ExpenseClaimLineEditor, {
            definition,
            modelValue: lines.value,
            "onUpdate:modelValue": (next: ExpenseClaimLineDraft[]) => {
              lines.value = next;
            }
          });
      }
    });

    app.component(
      "TInput",
      defineComponent({
        props: {
          value: { type: String, default: "" },
          modelValue: { type: String, default: "" },
          placeholder: { type: String, default: "" },
          type: { type: String, default: "text" },
          onChange: { type: Function, default: undefined }
        },
        setup(props, { attrs }) {
          capturedInputs.push({
            placeholder: props.placeholder,
            type: props.type,
            onChange: props.onChange as ((val: unknown) => void) | undefined,
            onUpdateModelValue: attrs["onUpdate:modelValue"] as ((val: unknown) => void) | undefined
          });
          return () => h("input", { value: props.modelValue || props.value, placeholder: props.placeholder });
        }
      })
    );

    app.component(
      "TSelect",
      defineComponent({
        props: {
          value: { type: String, default: "" },
          onChange: { type: Function, default: undefined }
        },
        setup(props) {
          capturedSelects.push({
            onChange: props.onChange as ((val: unknown) => void) | undefined
          });
          return () => h("select", { value: props.value });
        }
      })
    );

    app.component(
      "TDatePicker",
      defineComponent({
        props: {
          value: { type: String, default: "" },
          onChange: { type: Function, default: undefined }
        },
        setup(props) {
          capturedDatePickers.push({
            value: props.value,
            onChange: props.onChange as ((val: unknown) => void) | undefined
          });
          return () => h("input", { value: props.value });
        }
      })
    );
    app.component(
      "TButton",
      defineComponent({
        setup(_, { slots }) {
          return () => h("button", slots.default?.());
        }
      })
    );
    app.component(
      "BusinessEntryGrid",
      defineComponent({
        setup() {
          return () => h("div", { class: "grid-stub" });
        }
      })
    );

    await renderToString(app);

    const amountControl = capturedInputs.find((item) => item.placeholder === "如 128.50");
    expect(amountControl?.onUpdateModelValue).toBeTypeOf("function");
    amountControl!.onUpdateModelValue!("356.80");
    expect(lines.value[0]?.amountYuan).toBe("356.80");

    const categoryControl = capturedInputs.find((item) => item.placeholder.includes("差旅费"));
    categoryControl!.onChange!("零星材料");
    expect(lines.value[0]?.expenseCategory).toBe("零星材料");

    const purposeControl = capturedInputs.find((item) => item.placeholder.includes("花在何处"));
    purposeControl!.onChange!("现场紧急采购水泥");
    expect(lines.value[0]?.purpose).toBe("现场紧急采购水泥");

    const evidenceSelect = capturedSelects[0];
    expect(evidenceSelect?.onChange).toBeTypeOf("function");
    evidenceSelect!.onChange!("none");
    expect(lines.value[0]?.evidenceType).toBe("none");

    const datePicker = capturedDatePickers[0];
    expect(datePicker?.onChange).toBeTypeOf("function");
    datePicker!.onChange!("2026-12-20");
    expect(lines.value[0]?.occurredOn).toBe("2026-12-20");
  });

  it("sets allow-input=false on compact mobile viewports and scrolls + focuses newly added line card", async () => {
    const lines = ref<ExpenseClaimLineDraft[]>([makeLine()]);
    const capturedAllowInput: boolean[] = [];
    const listeners = new Set<(event: { matches: boolean }) => void>();
    let compactMatches = false;
    const originalWindow = globalThis.window;

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        matchMedia: () => ({
          get matches() {
            return compactMatches;
          },
          addEventListener: (_type: string, cb: (event: { matches: boolean }) => void) => {
            listeners.add(cb);
          },
          removeEventListener: (_type: string, cb: (event: { matches: boolean }) => void) => {
            listeners.delete(cb);
          }
        })
      }
    });

    async function captureDateAllowInput(nextCompact: boolean) {
      compactMatches = nextCompact;
      for (const listener of listeners) {
        listener({ matches: nextCompact });
      }
      capturedAllowInput.length = 0;
      const app = createSSRApp({
        setup() {
          return () => h(ExpenseClaimLineEditor, { definition, modelValue: lines.value });
        }
      });
      app.component("TInput", defineComponent({ setup() { return () => h("input"); } }));
      app.component("TSelect", defineComponent({ setup() { return () => h("select"); } }));
      app.component("TButton", defineComponent({ setup(_, { slots }) { return () => h("button", slots.default?.()); } }));
      app.component("BusinessEntryGrid", defineComponent({ setup() { return () => h("div"); } }));
      app.component(
        "TDatePicker",
        defineComponent({
          props: { allowInput: { type: Boolean, default: false } },
          setup(props) {
            capturedAllowInput.push(props.allowInput);
            return () => h("input");
          }
        })
      );
      await renderToString(app);
      return [...capturedAllowInput];
    }

    try {
      expect(await captureDateAllowInput(false)).toEqual([true]);
      expect(await captureDateAllowInput(true)).toEqual([false]);

      // Verify smooth scrollIntoView + focus on newly added mobile card (compactMatches is true)
      const emitted: ExpenseClaimLineDraft[][] = [];
      let editorBindings: {
        mobileCardsContainerRef: { value: unknown };
        addLine: () => void;
      } | null = null;

      const setupFn = (
        ExpenseClaimLineEditor as unknown as {
          setup: (
            props: { definition: BusinessEntrySceneDefinition; modelValue: ExpenseClaimLineDraft[] },
            ctx: { emit: (event: string, value: ExpenseClaimLineDraft[]) => void; expose: () => void }
          ) => {
            mobileCardsContainerRef: { value: unknown };
            addLine: () => void;
          };
        }
      ).setup;

      const harnessApp = createSSRApp({
        setup() {
          editorBindings = setupFn(
            { definition, modelValue: lines.value },
            {
              emit: (_event, next) => {
                emitted.push(next);
              },
              expose: () => undefined
            }
          );
          return () => h("div");
        }
      });
      await renderToString(harnessApp);
      expect(editorBindings).not.toBeNull();

      const scrollIntoView = vi.fn();
      const focus = vi.fn();
      const fakeCard = {
        scrollIntoView,
        querySelector: vi.fn(() => ({ focus }))
      };
      editorBindings!.mobileCardsContainerRef.value = {
        querySelectorAll: vi.fn(() => [{ scrollIntoView: vi.fn(), querySelector: vi.fn() }, fakeCard])
      };

      editorBindings!.addLine();
      await nextTick();
      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toHaveLength(2);
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "nearest" });
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    } finally {
      for (const listener of listeners) {
        listener({ matches: false });
      }
      if (originalWindow === undefined) {
        Reflect.deleteProperty(globalThis, "window");
      } else {
        Object.defineProperty(globalThis, "window", {
          configurable: true,
          writable: true,
          value: originalWindow
        });
      }
    }
  });
});

describe("ExpenseClaimLineEditor line deletion undo protection", () => {
  it("restores a deleted line losslessly to its original index, auto-dismisses after 6s, and replaces snapshot cleanly on consecutive deletions", async () => {
    vi.useFakeTimers();
    try {
      const line1 = makeLine({
        expenseCategory: "差旅费",
        occurredOn: "2026-12-10",
        purpose: "项目出差住宿",
        quantity: "2",
        receiptCount: "2",
        amountYuan: "680.00",
        evidenceType: "invoice",
        remark: "含早"
      });
      const line2 = makeLine({
        expenseCategory: "交通费",
        occurredOn: "2026-12-11",
        purpose: "往返高铁二等座",
        quantity: "1",
        receiptCount: "2",
        amountYuan: "256.50",
        evidenceType: "receipt_or_other",
        remark: "贵阳北-遵义"
      });
      const line3 = makeLine({
        expenseCategory: "办公费",
        occurredOn: "2026-12-12",
        purpose: "现场打印装订",
        quantity: "3",
        receiptCount: "1",
        amountYuan: "88.00",
        evidenceType: "none",
        noEvidenceReason: "文印小店暂未开票",
        remark: "竣工资料"
      });

      const lines = ref<ExpenseClaimLineDraft[]>([{ ...line1 }, { ...line2 }, { ...line3 }]);
      const setupFn = (
        ExpenseClaimLineEditor as unknown as {
          setup: (
            props: { definition: BusinessEntrySceneDefinition; modelValue: ExpenseClaimLineDraft[]; readonly?: boolean },
            ctx: {
              emit: (event: string, value: ExpenseClaimLineDraft[]) => void;
              expose: (exposed: Record<string, unknown>) => void;
            }
          ) => {
            pendingDeletedLine: { value: { line: ExpenseClaimLineDraft; index: number; summary: string } | null };
            removeLine: (index: number) => void;
            undoRemoveLine: () => void;
            clearUndoState: () => void;
          };
        }
      ).setup;

      const propsObj = {
        definition,
        get modelValue() {
          return lines.value;
        },
        readonly: false
      };

      let bindings!: ReturnType<typeof setupFn>;
      const harness = createSSRApp({
        setup() {
          bindings = setupFn(propsObj, {
            emit: (event, next) => {
              if (event === "update:modelValue") lines.value = next;
            },
            expose: () => undefined
          });
          return () => h("div");
        }
      });
      await renderToString(harness);

      // 1. Delete middle row (index 1)
      bindings.removeLine(1);
      expect(lines.value).toHaveLength(2);
      expect(lines.value.map((l) => l.expenseCategory)).toEqual(["差旅费", "办公费"]);
      expect(bindings.pendingDeletedLine.value).not.toBeNull();
      expect(bindings.pendingDeletedLine.value?.index).toBe(1);
      expect(bindings.pendingDeletedLine.value?.summary).toContain("已删除第 2 项费用明细");
      expect(bindings.pendingDeletedLine.value?.summary).toContain("交通费");
      expect(bindings.pendingDeletedLine.value?.summary).toContain("256.50 元");

      // 2. Undo before 6s restores exact snapshot at index 1 with all fields intact
      vi.advanceTimersByTime(3000);
      expect(bindings.pendingDeletedLine.value).not.toBeNull();
      bindings.undoRemoveLine();
      expect(bindings.pendingDeletedLine.value).toBeNull();
      expect(lines.value).toHaveLength(3);
      expect(lines.value[1]).toEqual(line2);
      expect(lines.value.map((l) => l.expenseCategory)).toEqual(["差旅费", "交通费", "办公费"]);

      // 3. Consecutive deletions replace snapshot and reset the 6s timer
      bindings.removeLine(0);
      expect(bindings.pendingDeletedLine.value?.line.expenseCategory).toBe("差旅费");
      vi.advanceTimersByTime(4500);
      // Delete another row at t=4.5s -> should replace snapshot and survive past original 6s mark
      bindings.removeLine(1);
      expect(lines.value).toHaveLength(1);
      expect(bindings.pendingDeletedLine.value?.line).toEqual(line3);
      vi.advanceTimersByTime(2500); // 7s after first delete, only 2.5s after second delete
      expect(bindings.pendingDeletedLine.value?.line.expenseCategory).toBe("办公费");

      // Cannot delete last remaining row
      bindings.removeLine(0);
      expect(lines.value).toHaveLength(1);
      expect(bindings.pendingDeletedLine.value?.line.expenseCategory).toBe("办公费");

      // 4. Auto-clears cleanly at 6s after the latest deletion
      vi.advanceTimersByTime(3500);
      expect(bindings.pendingDeletedLine.value).toBeNull();

      // Calling undo after expiry is a safe no-op
      bindings.undoRemoveLine();
      expect(lines.value).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders the undo banner with 撤销删除 button in live template after clicking delete and restores on click", async () => {
    interface TestNode {
      tag: string;
      text: string;
      props: Record<string, unknown>;
      children: TestNode[];
      parent: TestNode | null;
    }
    const mk = (tag: string, text = ""): TestNode => ({ tag, text, props: {}, children: [], parent: null });
    const clientRenderer = createRenderer<TestNode, TestNode>({
      createElement: mk,
      createText: (text) => mk("text", text),
      createComment: (text) => mk("comment", text),
      insert(el, parent, anchor) {
        if (el.parent) el.parent.children = el.parent.children.filter((item) => item !== el);
        el.parent = parent;
        const idx = anchor ? parent.children.indexOf(anchor) : -1;
        if (idx >= 0) parent.children.splice(idx, 0, el);
        else parent.children.push(el);
      },
      remove(el) {
        if (el.parent) {
          el.parent.children = el.parent.children.filter((item) => item !== el);
          el.parent = null;
        }
      },
      setText(el, text) { el.text = text; },
      setElementText(el, text) { el.text = text; },
      parentNode: (el) => el.parent,
      nextSibling: (el) => {
        const siblings = el.parent?.children ?? [];
        const idx = siblings.indexOf(el);
        return idx >= 0 ? (siblings[idx + 1] ?? null) : null;
      },
      patchProp(el, key, _prev, next) { el.props[key] = next; }
    });
    const walk = (n: TestNode): TestNode[] => [n, ...n.children.flatMap(walk)];
    const textOf = (n: TestNode): string => (n.tag === "text" ? n.text : n.text + n.children.map(textOf).join(""));

    const source = readFileSync(new URL("./ExpenseClaimLineEditor.vue", import.meta.url), "utf8");
    const { descriptor } = parse(source, { filename: "ExpenseClaimLineEditor.vue" });
    const script = compileScript(descriptor, { id: "expense-claim-line-editor-undo-test", inlineTemplate: true });
    const compiled = ts.transpileModule(script.content, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    }).outputText;
    const exports = {} as { default: Vue.Component };
    new Function("require", "exports", compiled)((name: string) => {
      if (name === "vue") return Vue;
      if (name === "@jiangkong/shared-domain") return sharedDomain;
      if (name === "../../../composables/useCompactViewport") return { useCompactViewport: () => ref(false) };
      if (name === "../../../lib/input-mode") return { vInputMode: {} };
      if (name === "../../../components/BusinessEntryGrid.vue") {
        return { __esModule: true, default: defineComponent({ render: () => h("div", { class: "grid-stub" }) }) };
      }
      if (name === "../../../components/JgMoneyInput.vue") {
        return { __esModule: true, default: defineComponent({ render: () => h("input") }) };
      }
      throw new Error(`Unexpected dependency: ${name}`);
    }, exports);
    const LiveEditor = exports.default;

    const lines = ref<ExpenseClaimLineDraft[]>([
      makeLine({ expenseCategory: "差旅费", purpose: "住宿", amountYuan: "300.00" }),
      makeLine({ expenseCategory: "餐费", purpose: "加班工作餐", amountYuan: "95.00" })
    ]);

    const root = mk("root");
    const app = clientRenderer.createApp(
      defineComponent({
        render: () =>
          h(LiveEditor, {
            definition,
            modelValue: lines.value,
            "onUpdate:modelValue": (next: ExpenseClaimLineDraft[]) => {
              lines.value = next;
            }
          })
      })
    );
    app.component("TInput", defineComponent({ setup() { return () => h("input"); } }));
    app.component("TSelect", defineComponent({ setup() { return () => h("select"); } }));
    app.component("TDatePicker", defineComponent({ setup() { return () => h("input"); } }));
    app.component("TButton", defineComponent({
      emits: ["click"],
      setup(_props, { slots, emit }) {
        return () => h("button", { onClick: () => emit("click") }, slots.default?.());
      }
    }));
    app.mount(root);
    await nextTick();

    expect(textOf(root)).not.toContain("撤销删除");
    const deleteRow2Btn = walk(root).find((n) => n.tag === "button" && textOf(n).trim() === "删除第 2 行");
    expect(deleteRow2Btn).toBeDefined();
    (deleteRow2Btn!.props.onClick as () => void)();
    await nextTick();

    expect(lines.value).toHaveLength(1);
    expect(textOf(root)).toContain("已删除第 2 项费用明细");
    expect(textOf(root)).toContain("餐费");
    expect(textOf(root)).toContain("95.00 元");

    const undoBtn = walk(root).find((n) => n.tag === "button" && textOf(n).trim() === "撤销删除");
    expect(undoBtn).toBeDefined();
    (undoBtn!.props.onClick as () => void)();
    await nextTick();

    expect(lines.value).toHaveLength(2);
    expect(lines.value[1]?.expenseCategory).toBe("餐费");
    expect(lines.value[1]?.purpose).toBe("加班工作餐");
    expect(lines.value[1]?.amountYuan).toBe("95.00");
    expect(textOf(root)).not.toContain("撤销删除");

    app.unmount();
  });

  it("uses z-index: 20 opaque surface undo bar, mobile two-row undo layout, stable WeakMap row keys, and clears undo state on parent form reset/type switch", () => {
    const editorSrc = readFileSync(new URL("./ExpenseClaimLineEditor.vue", import.meta.url), "utf8");
    expect(editorSrc).toContain("z-index: 20;");
    expect(editorSrc).toContain("background: var(--jg-color-bg-surface);");
    expect(editorSrc).toContain(':key="getLineKey(line)"');
    expect(editorSrc).not.toMatch(/<article[^>]*:key="index"/u);
    expect(editorSrc).toMatch(/\.expense-claim-line-editor__undo-bar\s*\{\s*flex-direction:\s*column;/u);

    const createPageSrc = readFileSync(new URL("../ExpenseClaimCreatePage.vue", import.meta.url), "utf8");
    const resetBlock = createPageSrc.slice(
      createPageSrc.indexOf("function resetForm("),
      createPageSrc.indexOf("function parseProcurementIdsQuery(")
    );
    expect(resetBlock).toContain("lineEditorRef.value?.clearUndoState?.()");

    const claimTypeBlock = createPageSrc.slice(
      createPageSrc.indexOf("function applyClaimTypeChange("),
      createPageSrc.indexOf("function applyProjectChange(")
    );
    expect(claimTypeBlock).toContain("lineEditorRef.value?.clearUndoState?.()");
  });
});
