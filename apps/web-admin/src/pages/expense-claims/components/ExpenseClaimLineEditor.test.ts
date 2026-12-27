import { createSSRApp, defineComponent, h, nextTick, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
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
