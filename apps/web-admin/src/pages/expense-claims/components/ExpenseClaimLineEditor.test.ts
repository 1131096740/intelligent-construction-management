import { createSSRApp, defineComponent, h, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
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
});
