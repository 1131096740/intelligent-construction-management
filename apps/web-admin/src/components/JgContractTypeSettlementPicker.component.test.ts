import {
  createRenderer,
  createSSRApp,
  defineComponent,
  h,
  nextTick,
  reactive,
  ref,
  ssrContextKey,
  type Component
} from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import JgContractTypeSettlementPicker from "./JgContractTypeSettlementPicker.vue";

interface PickerExposedProxy {
  primaryCategory: string;
  otherSettlementMode: string;
  showOtherSettlementChoices: boolean;
  showOtherPendingWarning: boolean;
  reset: () => void;
  onPrimaryCategoryChange: (rawValue: unknown) => void;
  onOtherSettlementChange: (rawValue: unknown) => void;
}

type VirtualNode = { tag: string; children: VirtualNode[] };

function mountRealPicker(initial: {
  modelValue?: string;
  relationship?: "inside" | "outside" | "upward";
  disabled?: boolean;
  resetKey?: number;
} = {}) {
  const makeNode = (tag: string): VirtualNode => ({ tag, children: [] });
  const renderer = createRenderer<VirtualNode, VirtualNode>({
    createElement: makeNode,
    createText: () => makeNode("text"),
    createComment: () => makeNode("comment"),
    insert: (child, parent) => {
      parent.children.push(child);
    },
    remove: () => undefined,
    setText: () => undefined,
    setElementText: () => undefined,
    parentNode: () => null,
    nextSibling: () => null,
    patchProp: () => undefined
  });

  const sfc = JgContractTypeSettlementPicker as unknown as Component & {
    setup: (props: Record<string, unknown>, ctx: Record<string, unknown>) => Record<string, unknown>;
  };
  const WrappedPicker = defineComponent({
    ...sfc,
    setup(props: Record<string, unknown>, ctx: Record<string, unknown>) {
      return sfc.setup(props, ctx);
    },
    render() {
      return h("div");
    }
  });

  const state = reactive({
    modelValue: initial.modelValue ?? "",
    relationship: initial.relationship ?? ("inside" as "inside" | "outside" | "upward"),
    disabled: initial.disabled ?? false,
    resetKey: initial.resetKey ?? 0
  });
  const emittedModelValues: string[] = [];
  const emittedChanges: string[] = [];
  const pickerRef = ref<PickerExposedProxy | null>(null);

  const app = renderer.createApp({
    render() {
      return h(WrappedPicker, {
        ref: pickerRef,
        modelValue: state.modelValue,
        relationship: state.relationship,
        disabled: state.disabled,
        resetKey: state.resetKey,
        "onUpdate:modelValue": (val: string) => {
          emittedModelValues.push(val);
          state.modelValue = val;
        },
        onChange: (val: string) => {
          emittedChanges.push(val);
        }
      });
    }
  });
  app.provide(ssrContextKey, { modules: new Set() });
  app.mount(makeNode("root"));
  if (!pickerRef.value) {
    throw new Error("JgContractTypeSettlementPicker failed to mount");
  }
  return {
    state,
    picker: pickerRef.value,
    emittedModelValues,
    emittedChanges,
    unmount: () => app.unmount()
  };
}

describe("JgContractTypeSettlementPicker component state machine (Handfeel B)", () => {
  it("clears pending 'other' state completely when resetKey increments after edit -> select other (unpicked) -> reset to blank create mode", async () => {
    const { state, picker, emittedModelValues, unmount } = mountRealPicker({
      modelValue: "material_purchase",
      relationship: "outside",
      resetKey: 0
    });

    try {
      expect(picker.primaryCategory).toBe("material_purchase");
      expect(picker.showOtherSettlementChoices).toBe(false);

      // User in edit mode switches dropdown to "其他合同" without choosing a settlement radio.
      picker.onPrimaryCategoryChange("other");
      await nextTick();

      expect(emittedModelValues).toEqual([""]);
      expect(state.modelValue).toBe("");
      expect(picker.primaryCategory).toBe("other");
      expect(picker.otherSettlementMode).toBe("");
      expect(picker.showOtherSettlementChoices).toBe(true);
      expect(picker.showOtherPendingWarning).toBe(true);

      // Parent switches from edit mode back to blank create mode (modelValue stays "" === "", resetKey increments).
      state.modelValue = "";
      state.resetKey += 1;
      await nextTick();

      expect(picker.primaryCategory).toBe("");
      expect(picker.otherSettlementMode).toBe("");
      expect(picker.showOtherSettlementChoices).toBe(false);
      expect(picker.showOtherPendingWarning).toBe(false);
    } finally {
      unmount();
    }
  });

  it("clears pending 'other' state via resetKey when starting from blank create mode (no empty echo emitted)", async () => {
    const { state, picker, emittedModelValues, unmount } = mountRealPicker({
      modelValue: "",
      relationship: "inside",
      resetKey: 0
    });

    try {
      picker.onPrimaryCategoryChange("other");
      await nextTick();

      expect(emittedModelValues).toEqual([]);
      expect(picker.primaryCategory).toBe("other");
      expect(picker.showOtherPendingWarning).toBe(true);

      state.resetKey += 1;
      await nextTick();

      expect(picker.primaryCategory).toBe("");
      expect(picker.otherSettlementMode).toBe("");
      expect(picker.showOtherSettlementChoices).toBe(false);
      expect(picker.showOtherPendingWarning).toBe(false);
    } finally {
      unmount();
    }
  });

  it("consumes self-emitted empty echo strictly once and supports direct reset() and same-tick resetKey + hydration", async () => {
    const { state, picker, unmount } = mountRealPicker({
      modelValue: "material_purchase",
      relationship: "inside",
      resetKey: 0
    });

    try {
      // Trigger self-emitted "" echo once; echo is consumed while keeping pending "other" UI open.
      picker.onPrimaryCategoryChange("other");
      await nextTick();
      expect(picker.primaryCategory).toBe("other");

      // Pick a standard category, then parent clears modelValue externally without touching resetKey.
      picker.onPrimaryCategoryChange("labor_subcontract");
      await nextTick();
      expect(state.modelValue).toBe("labor_subcontract");

      state.modelValue = "";
      await nextTick();
      expect(picker.primaryCategory).toBe("");
      expect(picker.showOtherSettlementChoices).toBe(false);

      // Select "other" again and verify exposed reset() method clears state immediately.
      picker.onPrimaryCategoryChange("other");
      expect(picker.primaryCategory).toBe("other");
      picker.reset();
      expect(picker.primaryCategory).toBe("");
      expect(picker.otherSettlementMode).toBe("");
      expect(picker.showOtherPendingWarning).toBe(false);

      // Select "other", then in the same tick increment resetKey AND hydrate a new non-empty record.
      picker.onPrimaryCategoryChange("other");
      await nextTick();
      state.resetKey += 1;
      state.modelValue = "equipment_rental";
      await nextTick();
      expect(picker.primaryCategory).toBe("equipment_rental");
      expect(picker.showOtherSettlementChoices).toBe(false);
    } finally {
      unmount();
    }
  });

  it("handles two-way choice selection, upward coercion, and SSR template rendering cleanly", async () => {
    const { state, picker, emittedModelValues, unmount } = mountRealPicker({
      modelValue: "",
      relationship: "outside",
      resetKey: 0
    });

    try {
      picker.onPrimaryCategoryChange("other");
      await nextTick();
      expect(picker.showOtherPendingWarning).toBe(true);

      picker.onOtherSettlementChange("general_direct_payment");
      await nextTick();
      expect(state.modelValue).toBe("general_direct_payment");
      expect(picker.showOtherPendingWarning).toBe(false);

      // Switching relationship to upward coerces direct payment / other to canonical "other".
      state.relationship = "upward";
      await nextTick();
      expect(state.modelValue).toBe("other");
      expect(picker.otherSettlementMode).toBe("other");
      expect(picker.showOtherSettlementChoices).toBe(false);
      expect(emittedModelValues).toEqual(["general_direct_payment", "other"]);
    } finally {
      unmount();
    }

    const ssrApp = createSSRApp({
      render: () =>
        h(JgContractTypeSettlementPicker as Component, {
          modelValue: "general_direct_payment",
          relationship: "inside",
          testIdPrefix: "real-picker"
        })
    });
    for (const name of ["TSelect", "TRadioGroup", "TRadio", "TTag"]) {
      ssrApp.component(
        name,
        defineComponent({
          name,
          setup(_, { slots }) {
            return () => h("div", slots.default?.());
          }
        })
      );
    }
    const html = await renderToString(ssrApp);
    expect(html).toContain('data-testid="real-picker"');
    expect(html).toContain('data-testid="real-picker-other-mode"');
    expect(html).toContain("免结算按合同直接付款");
  });
});
