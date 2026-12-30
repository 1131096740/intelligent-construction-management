import { createRenderer, createSSRApp, defineComponent, h, nextTick, reactive, ssrContextKey, type Component, type Ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import type { NotionBillDocument } from "@jiangkong/shared-domain";
import type { SimpleContractForm } from "../../../api/simple-contract-workbench.api";
import { emptyNotionBill } from "./notion-bill.utils";
import SimpleContractStep1Form from "./SimpleContractStep1Form.vue";

vi.mock("../../../api/simple-contract-workbench.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../api/simple-contract-workbench.api")>();
  return {
    ...actual,
    searchSimpleContractCompanies: vi.fn().mockResolvedValue([])
  };
});

type Step1Bindings = {
  pickerRelationship: Ref<"inside" | "outside" | "upward">;
  isDirectPayment: Ref<boolean>;
  advanceLimitInputText: Ref<string>;
  amountInputText: Ref<string>;
  onContractTypeChange: (value: unknown) => void;
  onAdvanceLimitInput: (raw: string) => void;
  onAmountInput: (raw: string) => void;
  onTaxRateChange: (value: unknown) => void;
  onInvoiceTypeChange: (value: unknown) => void;
};

function makeForm(overrides: Partial<SimpleContractForm> = {}): SimpleContractForm {
  return {
    contractName: "测试合同",
    contractNo: "",
    contractTypeKey: "other",
    contractRelationship: "in_ledger",
    amountNature: "uncapped",
    advanceLimitYuan: 50000,
    partyA: { name: "我方公司" },
    partyB: { name: "合作单位" },
    amountYuan: null,
    taxRatePercent: "9",
    invoiceType: "增值税专用发票",
    pricingMode: "无固定总价",
    signDate: "",
    startDate: "",
    endDate: "",
    deliveryLocation: "",
    qualityRequirement: "",
    settlementMethod: "",
    paymentTermsText: "",
    extraClausesText: "",
    ...overrides
  };
}

async function mountStep1(
  initialForm: SimpleContractForm,
  mode: "new_contract" | "takeover" = "takeover"
) {
  let captured: Step1Bindings | undefined;
  const form = reactive(initialForm);
  const bill = reactive(emptyNotionBill() as NotionBillDocument);
  const sfc = SimpleContractStep1Form as unknown as Component & {
    setup: (props: Record<string, unknown>, ctx: Record<string, unknown>) => Step1Bindings;
  };
  const Wrapped = defineComponent({
    ...sfc,
    setup(props, ctx) {
      const result = sfc.setup(props, ctx);
      captured = result;
      return result;
    }
  });
  const app = createSSRApp({
    render() {
      return h(Wrapped, {
        projectId: "proj-1",
        projects: [{ label: "示范项目", value: "proj-1" }],
        versionId: "",
        files: [],
        pending: [],
        mode,
        form,
        bill,
        "onUpdate:form": (next: SimpleContractForm) => Object.assign(form, next),
        "onUpdate:bill": (next: NotionBillDocument) => Object.assign(bill, next)
      });
    }
  });
  for (const name of [
    "TCard", "TSelect", "TInput", "TTextarea", "TInputNumber", "TDatePicker",
    "TAlert", "TTag", "TRadioGroup", "TRadioButton", "TRadio", "TButton",
    "TPopconfirm", "TTable", "TDialog", "TLoading"
  ]) {
    app.component(name, defineComponent({ setup(_, { slots }) { return () => h("div", slots.default?.()); } }));
  }
  const html = await renderToString(app);
  if (!captured) throw new Error("SimpleContractStep1Form setup did not run");
  return { form, bill, bindings: captured, html };
}

describe("SimpleContractStep1Form contract type options", () => {
  it("wires JgContractTypeSettlementPicker inside a non-label full-width group and maps relationships cleanly", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const step1Src = fs.readFileSync(path.resolve(__dirname, "./SimpleContractStep1Form.vue"), "utf8");
    expect(step1Src).toContain("<JgContractTypeSettlementPicker");
    expect(step1Src).toContain('class="field-group field-group--full"');
    expect(step1Src).not.toMatch(/<label\b[^>]*>(?:(?!<\/label>)[\s\S])*<JgContractTypeSettlementPicker/u);

    const { form, bindings, html } = await mountStep1(makeForm({ contractRelationship: "in_ledger" }), "takeover");
    expect(bindings.pickerRelationship.value).toBe("inside");
    expect(html).toContain('data-testid="simple-contract-type-picker"');
    expect(html).toContain("合同约定结算条款（文本）");

    form.contractRelationship = "affiliate";
    await nextTick();
    expect(bindings.pickerRelationship.value).toBe("outside");

    form.contractRelationship = "upward";
    await nextTick();
    expect(bindings.pickerRelationship.value).toBe("upward");
  });

  it("clears advanceLimitYuan, sets isDirectPayment, and hides the settlement clause field when switching to general_direct_payment", async () => {
    const { form, bindings } = await mountStep1(
      makeForm({ contractTypeKey: "other", amountNature: "uncapped", advanceLimitYuan: 80000 }),
      "new_contract"
    );
    expect(bindings.isDirectPayment.value).toBe(false);
    bindings.onContractTypeChange("");
    expect(form.contractTypeKey).toBe("");
    expect(bindings.isDirectPayment.value).toBe(false);

    bindings.onContractTypeChange("general_direct_payment");
    expect(bindings.isDirectPayment.value).toBe(true);
    expect(form.contractTypeKey).toBe("general_direct_payment");
    expect(form.advanceLimitYuan).toBeNull();

    const directMount = await mountStep1(
      makeForm({ contractTypeKey: "general_direct_payment", amountNature: "fixed", amountYuan: 12000 }),
      "new_contract"
    );
    expect(directMount.html).not.toContain("合同约定结算条款（文本）");
    expect(directMount.html).toContain("付款约定说明");
  });

  it("normalizes cleared taxRatePercent and invoiceType to empty string so JSON serialization preserves keys", async () => {
    const { form, bindings } = await mountStep1(
      makeForm({ taxRatePercent: "13", invoiceType: "增值税专用发票" }),
      "new_contract"
    );

    bindings.onTaxRateChange(undefined);
    bindings.onInvoiceTypeChange(undefined);

    expect(form.taxRatePercent).toBe("");
    expect(form.invoiceType).toBe("");
    const serialized = JSON.parse(JSON.stringify(form)) as Record<string, unknown>;
    expect(serialized).toHaveProperty("taxRatePercent", "");
    expect(serialized).toHaveProperty("invoiceType", "");

    bindings.onTaxRateChange(null);
    bindings.onInvoiceTypeChange(null);
    expect(form.taxRatePercent).toBe("");
    expect(form.invoiceType).toBe("");

    bindings.onTaxRateChange("9");
    bindings.onInvoiceTypeChange("增值税普通发票");
    expect(form.taxRatePercent).toBe("9");
    expect(form.invoiceType).toBe("增值税普通发票");
  });

  it("Wave 2: unlocks project selector for non-change drafts and asks TDesign confirmation before emitting scope-change", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const step1Src = fs.readFileSync(path.resolve(__dirname, "./SimpleContractStep1Form.vue"), "utf8");
    expect(step1Src).not.toContain("Boolean(versionId) || projectLocked");
    expect(step1Src).toContain('data-testid="simple-contract-project-switch-dialog"');
    expect(step1Src).toContain("confirmProjectSwitch");
  });

  it("uses JgMoneyInput for contract amount and advance limit and keeps numeric model values synchronized", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const step1Src = fs.readFileSync(path.resolve(__dirname, "./SimpleContractStep1Form.vue"), "utf8");
    expect(step1Src.match(/<JgMoneyInput\b/gu)?.length).toBe(2);
    expect(step1Src).not.toContain("<t-input-number");

    const { form, bindings } = await mountStep1(
      makeForm({ amountNature: "fixed", pricingMode: "固定总价", amountYuan: null, advanceLimitYuan: null }),
      "new_contract"
    );

    bindings.onAmountInput("240000.1234");
    expect(form.amountYuan).toBe(240000.1234);
    expect(bindings.amountInputText.value).toBe("240000.1234");

    bindings.onAmountInput("240000.");
    expect(form.amountYuan).toBeNull();
    expect(bindings.amountInputText.value).toBe("240000.");

    form.amountYuan = 339;
    await nextTick();
    expect(bindings.amountInputText.value).toBe("339.00");

    bindings.onAdvanceLimitInput("50000.50");
    expect(form.advanceLimitYuan).toBe(50000.5);
    bindings.onAdvanceLimitInput("");
    expect(form.advanceLimitYuan).toBeNull();
  });

  it("enforces 2-decimal precision on change_supplement inputs to match backend persistence without silent truncation (PR-3B)", async () => {
    const { form, bindings } = await mountStep1(
      makeForm({
        contractTypeKey: "change_supplement",
        changeDirection: "increase",
        amountNature: "fixed",
        pricingMode: "固定总价",
        amountYuan: null
      }),
      "new_contract"
    );

    // 4-decimal input on change_supplement is not silently accepted as valid truncated cents
    bindings.onAmountInput("100.1234");
    expect(form.amountYuan).toBeNull();
    expect(bindings.amountInputText.value).toBe("100.1234");

    // 2-decimal input is accepted cleanly
    bindings.onAmountInput("100.25");
    expect(form.amountYuan).toBe(100.25);
    expect(bindings.amountInputText.value).toBe("100.25");
  });

  it("resets dirty money draft text when switching form object or versionId", async () => {
    type Node = { tag: string; children: Node[] };
    const makeNode = (tag: string): Node => ({ tag, children: [] });
    const renderer = createRenderer<Node, Node>({
      createElement: makeNode,
      createText: () => makeNode("text"),
      createComment: () => makeNode("comment"),
      insert: (child, parent) => { parent.children.push(child); },
      remove: () => undefined,
      setText: () => undefined,
      setElementText: () => undefined,
      parentNode: () => null,
      nextSibling: () => null,
      patchProp: () => undefined
    });

    let captured: Step1Bindings | undefined;
    const sfc = SimpleContractStep1Form as unknown as Component & {
      setup: (props: Record<string, unknown>, ctx: Record<string, unknown>) => Step1Bindings;
    };
    const Wrapped = defineComponent({
      ...sfc,
      setup(props, ctx) {
        const result = sfc.setup(props, ctx);
        captured = result;
        return result;
      }
    });

    const bill = reactive(emptyNotionBill() as NotionBillDocument);
    const state = reactive({
      versionId: "ver-a",
      form: makeForm({
        amountNature: "fixed",
        pricingMode: "固定总价",
        amountYuan: null,
        advanceLimitYuan: null
      })
    });

    const app = renderer.createApp({
      render() {
        return h(Wrapped, {
          projectId: "proj-1",
          projects: [{ label: "示范项目", value: "proj-1" }],
          versionId: state.versionId,
          files: [],
          pending: [],
          mode: "new_contract",
          form: state.form,
          bill,
          "onUpdate:form": (next: SimpleContractForm) => { state.form = next; },
          "onUpdate:bill": (next: NotionBillDocument) => Object.assign(bill, next)
        });
      }
    });
    app.provide(ssrContextKey, { modules: new Set() });
    for (const name of [
      "TCard", "TSelect", "TInput", "TTextarea", "TInputNumber", "TDatePicker",
      "TAlert", "TTag", "TRadioGroup", "TRadioButton", "TRadio", "TButton",
      "TPopconfirm", "TTable", "TDialog", "TLoading"
    ]) {
      app.component(name, defineComponent({ setup(_, { slots }) { return () => h("div", slots.default?.()); } }));
    }
    app.mount(makeNode("root"));
    if (!captured) throw new Error("SimpleContractStep1Form setup did not run");

    // Type invalid incomplete text in draft A (both forms have amountYuan: null / advanceLimitYuan: null)
    captured.onAmountInput("240000.");
    captured.onAdvanceLimitInput("50000.123");
    expect(captured.amountInputText.value).toBe("240000.");
    expect(captured.advanceLimitInputText.value).toBe("50000.123");

    // Switch to draft B by replacing form reference
    state.form = makeForm({
      amountNature: "fixed",
      pricingMode: "固定总价",
      amountYuan: null,
      advanceLimitYuan: null
    });
    await nextTick();
    expect(captured.amountInputText.value).toBe("");
    expect(captured.advanceLimitInputText.value).toBe("");

    // Type invalid text again, then switch versionId on the same form object
    captured.onAmountInput("100.12345");
    captured.onAdvanceLimitInput("88.");
    expect(captured.amountInputText.value).toBe("100.12345");
    expect(captured.advanceLimitInputText.value).toBe("88.");

    state.versionId = "ver-b";
    await nextTick();
    expect(captured.amountInputText.value).toBe("");
    expect(captured.advanceLimitInputText.value).toBe("");

    app.unmount();
  });
});
