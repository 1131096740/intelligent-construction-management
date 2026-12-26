import { createSSRApp, defineComponent, h, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import ProcurementLineEditor, { type ProcurementLineDraft } from "./ProcurementLineEditor.vue";

function makeLine(overrides: Partial<ProcurementLineDraft> = {}): ProcurementLineDraft {
  return {
    materialName: "",
    specification: "",
    unit: "",
    quantity: "",
    estimatedUnitPrice: "",
    estimatedAmount: "",
    note: "",
    ...overrides
  };
}

describe("ProcurementLineEditor mobile cards and currency formatting", () => {
  it("formats zero selection and zero total as ¥0.00 and updates lines with auto-calculated subtotals on mobile cards", async () => {
    const lines = ref<ProcurementLineDraft[]>([makeLine()]);
    const capturedInputs: Array<{
      placeholder: string;
      onChange?: (val: unknown) => void;
      onUpdateModelValue?: (val: unknown) => void;
    }> = [];

    function createApp() {
      capturedInputs.length = 0;
      const app = createSSRApp({
        setup() {
          return () =>
            h(ProcurementLineEditor, {
              modelValue: lines.value,
              "onUpdate:modelValue": (next: ProcurementLineDraft[]) => {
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
      return app;
    }

    const initialHtml = await renderToString(createApp());
    expect(initialHtml).toContain("所选预计合计：¥0.00");
    expect(initialHtml).not.toContain("0.0000 元");
    expect(initialHtml).toContain('aria-label="移动端采购材料明细卡片"');

    const nameInput = capturedInputs.find((item) => item.placeholder.includes("镀锌钢管"));
    expect(nameInput?.onChange).toBeTypeOf("function");
    nameInput!.onChange!("镀锌钢管");
    expect(lines.value[0]?.materialName).toBe("镀锌钢管");

    await renderToString(createApp());
    const qtyInput = capturedInputs.find((item) => item.placeholder === "可留空");
    const priceInputs = capturedInputs.filter((item) => item.placeholder === "可留空");
    expect(qtyInput?.onChange).toBeTypeOf("function");
    qtyInput!.onChange!("4");
    await renderToString(createApp());
    const unitPriceInput = capturedInputs.filter((item) => item.placeholder === "可留空")[1];
    expect(unitPriceInput?.onUpdateModelValue).toBeTypeOf("function");
    unitPriceInput!.onUpdateModelValue!("25.5");

    const updatedHtml = await renderToString(createApp());
    expect(updatedHtml).toContain("小计：¥102.00");
    expect(updatedHtml).toContain("预计合计：¥102.00");
    expect(priceInputs.length).toBeGreaterThanOrEqual(2);
  });
});
