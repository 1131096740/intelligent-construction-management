import { createSSRApp, defineComponent, h, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { GeneralProcurementRequestLine } from "@jiangkong/shared-domain";
import GeneralProcurementRequestGrid from "./GeneralProcurementRequestGrid.vue";

function makeLine(overrides: Partial<GeneralProcurementRequestLine> = {}): GeneralProcurementRequestLine {
  return {
    id: "line-1",
    name: "",
    specification: null,
    unit: null,
    quantity: null,
    unitPrice: null,
    estimatedAmount: null,
    requiredOn: null,
    note: null,
    ...overrides
  };
}

describe("GeneralProcurementRequestGrid mobile card form", () => {
  it("renders editable mobile cards that update fields and auto-calculate subtotals, and renders readonly cards cleanly", async () => {
    const lines = ref<GeneralProcurementRequestLine[]>([makeLine()]);
    const capturedInputs: Array<{
      placeholder: string;
      onChange?: (val: unknown) => void;
      onUpdateModelValue?: (val: unknown) => void;
    }> = [];

    function renderGrid(readonly = false) {
      capturedInputs.length = 0;
      const app = createSSRApp({
        setup() {
          return () =>
            h(GeneralProcurementRequestGrid, {
              lines: lines.value,
              readonly,
              "onUpdate:lines": (next: GeneralProcurementRequestLine[]) => {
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
            onChange: { type: Function, default: undefined }
          },
          setup(props, { attrs }) {
            capturedInputs.push({
              placeholder: props.placeholder,
              onChange: props.onChange as ((val: unknown) => void) | undefined,
              onUpdateModelValue: attrs["onUpdate:modelValue"] as ((val: unknown) => void) | undefined
            });
            return () => h("input", { value: props.modelValue || props.value, placeholder: props.placeholder });
          }
        })
      );
      app.component(
        "TDatePicker",
        defineComponent({
          props: { value: { type: String, default: "" } },
          setup(props) {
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
        "JgBusinessGrid",
        defineComponent({
          setup() {
            return () => h("div", { class: "grid-stub" });
          }
        })
      );
      return renderToString(app);
    }

    const editHtml = await renderGrid(false);
    expect(editHtml).toContain('aria-label="移动端综合采购需求卡片"');

    capturedInputs.find((item) => item.placeholder.includes("办公椅"))!.onChange!("复印纸");
    await renderGrid(false);
    const nullableInputs = capturedInputs.filter((item) => item.placeholder === "可留空");
    nullableInputs[0]!.onChange!("3");
    await renderGrid(false);
    capturedInputs.filter((item) => item.placeholder === "可留空")[1]!.onUpdateModelValue!("120");

    const updatedHtml = await renderGrid(false);
    expect(lines.value[0]?.name).toBe("复印纸");
    expect(updatedHtml).toContain("小计：¥360.00");

    const readonlyHtml = await renderGrid(true);
    expect(readonlyHtml).toContain("复印纸");
    expect(readonlyHtml).toContain("¥360.00");
    expect(readonlyHtml).toContain("预计金额合计：¥360.00");

    lines.value = [
      ...lines.value,
      makeLine({ id: "line-2", name: "中性笔", quantity: "10", unit: "支" })
    ];
    const partialHtml = await renderGrid(true);
    expect(partialHtml).toContain("已核价 1/2 项小计：¥360.00");
  });

  it("disables date picker allow-input on compact mobile viewports while preserving keyboard entry on desktop", async () => {
    const lines = ref<GeneralProcurementRequestLine[]>([makeLine()]);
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

    async function captureDatePickerAllowInput(nextCompact: boolean) {
      compactMatches = nextCompact;
      for (const listener of listeners) {
        listener({ matches: nextCompact });
      }
      capturedAllowInput.length = 0;
      const app = createSSRApp({
        setup() {
          return () => h(GeneralProcurementRequestGrid, { lines: lines.value });
        }
      });
      app.component("TInput", defineComponent({ setup() { return () => h("input"); } }));
      app.component("TButton", defineComponent({ setup(_, { slots }) { return () => h("button", slots.default?.()); } }));
      app.component("JgBusinessGrid", defineComponent({ setup() { return () => h("div"); } }));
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
      expect(await captureDatePickerAllowInput(false)).toEqual([true]);
      expect(await captureDatePickerAllowInput(true)).toEqual([false]);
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
