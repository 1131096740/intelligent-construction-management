/* eslint-disable vue/one-component-per-file */
import { createSSRApp, defineComponent, effectScope, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  apiFetch: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: () => undefined,
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("../api/api-fetch", () => ({
  apiFetch: apiMocks.apiFetch
}));

import JgInvoiceSlotCard, {
  DEFAULT_VAT_RATE_OPTIONS,
  UNSTRUCTURED_INVOICE_REQUIREMENT_LABEL,
  calculateVatBreakdown,
  createEmptyInvoiceSlotDraft,
  formatInvoiceSlotSummary,
  hasInvoiceAgreementConflict,
  mergeVatRateOptions,
  resolveInvoiceRequirementLabel
} from "./JgInvoiceSlotCard.vue";

function renderSlot(props: Record<string, unknown>) {
  const app = createSSRApp({
    render: () => h(JgInvoiceSlotCard, props)
  });
  app.component(
    "TTag",
    defineComponent({
      props: { theme: String, variant: String },
      setup(tagProps, { slots }) {
        return () =>
          h(
            "span",
            { "data-theme": tagProps.theme, "data-variant": tagProps.variant },
            slots.default?.()
          );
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
    "TAlert",
    defineComponent({
      props: { theme: String, message: String },
      setup(alertProps) {
        return () =>
          h("div", { "data-alert": alertProps.theme }, alertProps.message);
      }
    })
  );
  app.component("TSelect", defineComponent({ setup: () => () => h("div") }));
  app.component("TInput", defineComponent({ setup: () => () => h("input") }));
  app.component("TTextarea", defineComponent({ setup: () => () => h("textarea") }));
  return renderToString(app);
}

describe("JgInvoiceSlotCard helpers and component", () => {
  it("provides statutory default VAT rate options and merges enabled API options without duplicates", () => {
    expect(DEFAULT_VAT_RATE_OPTIONS.map((item) => item.value)).toEqual([
      "13",
      "9",
      "6",
      "3",
      "1",
      "0"
    ]);
    expect(mergeVatRateOptions([])).toEqual(DEFAULT_VAT_RATE_OPTIONS);
    const merged = mergeVatRateOptions([
      { rateValue: "13.00", label: "增值税 13%", enabled: true, sortOrder: 1 },
      { rateValue: "5", label: "征收率", enabled: true, sortOrder: 2 },
      { rateValue: "17", label: "停用旧税率", enabled: false, sortOrder: 3 }
    ]);
    expect(merged[0]).toEqual({ value: "13", label: "增值税 13%" });
    expect(merged[1]).toEqual({ value: "5", label: "5%（征收率）" });
    expect(merged.some((item) => item.value === "17")).toBe(false);
    expect(merged.some((item) => item.value === "9")).toBe(true);
    expect(merged.some((item) => item.value === "0")).toBe(true);
  });

  it("computes tax-exclusive amount and tax amount with exact BigInt cent reconciliation", () => {
    const r13 = calculateVatBreakdown("10000.00", "13");
    expect(r13).not.toBeNull();
    expect(r13!.taxInclusiveFormatted).toBe("¥10,000.00");
    expect(r13!.taxExclusiveFormatted).toBe("¥8,849.56");
    expect(r13!.taxAmountFormatted).toBe("¥1,150.44");
    expect(r13!.taxExclusiveCents + r13!.taxAmountCents).toBe(r13!.taxInclusiveCents);

    const r9 = calculateVatBreakdown("10900", "9");
    expect(r9?.taxExclusiveFormatted).toBe("¥10,000.00");
    expect(r9?.taxAmountFormatted).toBe("¥900.00");

    const r0 = calculateVatBreakdown("5000.55", "0");
    expect(r0?.taxExclusiveFormatted).toBe("¥5,000.55");
    expect(r0?.taxAmountFormatted).toBe("¥0.00");

    const subCent = calculateVatBreakdown("1000.005", "13");
    expect(subCent?.taxInclusiveCents).toBe(100001n);
    expect(subCent!.taxExclusiveCents + subCent!.taxAmountCents).toBe(100001n);

    expect(calculateVatBreakdown("0", "13")).toBeNull();
    expect(calculateVatBreakdown("-100", "13")).toBeNull();
  });

  it("detects contradiction between payment agreement invoice text and structured 不要求发票", () => {
    expect(hasInvoiceAgreementConflict(false, "验收合格后凭增值税专用发票付款")).toBe(true);
    expect(hasInvoiceAgreementConflict("不要求发票", "开具 13% 专票后支付")).toBe(true);
    expect(hasInvoiceAgreementConflict("不要求发票", "验收后30日支付")).toBe(false);
    expect(hasInvoiceAgreementConflict(true, "凭增值税专用发票付款")).toBe(false);

    expect(
      resolveInvoiceRequirementLabel("不要求发票", "凭增值税专用发票付款")
    ).toEqual({
      label: UNSTRUCTURED_INVOICE_REQUIREMENT_LABEL,
      hasConflict: true
    });
    expect(resolveInvoiceRequirementLabel("不要求发票", "月结30天")).toEqual({
      label: "不要求发票",
      hasConflict: false
    });
  });

  it("formats compact summary and renders collapsed conflict warning without blocking", async () => {
    const draft = {
      ...createEmptyInvoiceSlotDraft(),
      invoiceType: "vat_special" as const,
      invoiceNumber: "24440001",
      taxRatePercent: "13",
      taxInclusiveAmountYuan: "10000.00",
      attachmentNote: "已附数电专票"
    };
    const summary = formatInvoiceSlotSummary(draft);
    expect(summary).toContain("增值税专用发票");
    expect(summary).toContain("24440001");
    expect(summary).toContain("不含税 ¥8,849.56");
    expect(summary).toContain("税额 ¥1,150.44");

    const html = await renderSlot({
      modelValue: draft,
      structuredRequiresInvoice: false,
      paymentAgreementText: "凭增值税专用发票付款",
      defaultExpanded: false
    });
    expect(html).toContain("待核对发票约定");
    expect(html).toContain(UNSTRUCTURED_INVOICE_REQUIREMENT_LABEL);
    expect(html).toContain("展开填写 / 演算税额");
    expect(html).toContain("增值税专用发票");
  });

  it("returns empty summary when untouched or stale 13%-only draft has no actual invoice input", async () => {
    const empty = createEmptyInvoiceSlotDraft();
    expect(empty.taxRatePercent).toBe("");
    expect(formatInvoiceSlotSummary(empty)).toBe("");

    // Legacy saved draft that had default taxRatePercent: "13" without user input
    expect(
      formatInvoiceSlotSummary({
        invoiceType: "",
        invoiceNumber: "   ",
        taxRatePercent: "13",
        taxInclusiveAmountYuan: "",
        attachmentNote: ""
      })
    ).toBe("");

    // Picking invoiceType alone must not invent a 13% tax rate
    expect(
      formatInvoiceSlotSummary({
        ...createEmptyInvoiceSlotDraft(),
        invoiceType: "vat_special"
      })
    ).toBe("票种：增值税专用发票");

    // Explicit 9% rate without amount is preserved
    expect(
      formatInvoiceSlotSummary({
        ...createEmptyInvoiceSlotDraft(),
        invoiceType: "vat_special",
        taxRatePercent: "9"
      })
    ).toBe("票种：增值税专用发票；税率 9%");

    // Amount entered without tax rate is preserved without inventing 13%
    expect(
      formatInvoiceSlotSummary({
        ...createEmptyInvoiceSlotDraft(),
        taxInclusiveAmountYuan: "10000"
      })
    ).toBe("含税金额：10000元");

    const html = await renderSlot({ modelValue: empty, defaultExpanded: false });
    expect(html).toContain("可选 · 不阻塞流程");
    expect(html).not.toContain("税率 13%");
    expect(html).not.toContain("已填辅助信息");
  });

  it("does not raise conflict warnings for negated invoice phrases while keeping mixed/positive clauses flagged", () => {
    const nonConflicts = [
      "验收合格后付款，无需发票",
      "验收后30日内付款，不开发票",
      "本笔款项不含发票",
      "无票付款",
      "免开票",
      "不开具增值税专用发票",
      "无需提供13%专票",
      "暂不开发票",
      "不含增值税，无需发票",
      "无发票要求",
      "本合同不提供发票",
      "不要求发票，但需开具收据",
      "免开增值税专用发票"
    ];
    for (const agreement of nonConflicts) {
      expect(hasInvoiceAgreementConflict(false, agreement), agreement).toBe(false);
      expect(hasInvoiceAgreementConflict("不要求发票", agreement), agreement).toBe(false);
      expect(hasInvoiceAgreementConflict(null, agreement), agreement).toBe(false);
    }

    const conflicts = [
      "验收合格后凭增值税专用发票付款",
      "预付款无需发票，结算款凭增值税专用发票付款",
      "结算价不含增值税，凭普通发票付款",
      "免除违约金，凭增值税发票付款",
      "未收到发票暂不付款",
      "无发票不付款"
    ];
    for (const agreement of conflicts) {
      expect(hasInvoiceAgreementConflict(false, agreement), agreement).toBe(true);
    }
  });

  it("retries VAT rate dictionary loading after HTTP failure or network error, then locks after success", async () => {
    apiMocks.apiFetch.mockReset();
    apiMocks.apiFetch
      .mockResolvedValueOnce({ ok: false, json: async () => [] })
      .mockRejectedValueOnce(new Error("网络断开"))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ rateValue: "5", label: "简易征收", enabled: true, sortOrder: 1 }]
      });

    const scope = effectScope();
    const bindings = scope.run(() =>
      (
        JgInvoiceSlotCard as unknown as {
          setup: (
            props: Record<string, unknown>,
            ctx: { expose: () => void; emit: () => void }
          ) => {
            loadVatRateOptions: () => Promise<void>;
            rateOptions: { value: Array<{ value: string; label: string }> };
            ratesLoaded: { value: boolean };
            ratesLoadNotice: { value: string };
          };
        }
      ).setup({ defaultExpanded: false }, { expose() {}, emit() {} })
    );
    if (!bindings) throw new Error("Failed to setup JgInvoiceSlotCard");

    // 1st attempt: HTTP !ok -> notice shown, ratesLoaded remains false
    await bindings.loadVatRateOptions();
    expect(apiMocks.apiFetch).toHaveBeenCalledTimes(1);
    expect(bindings.ratesLoaded.value).toBe(false);
    expect(bindings.ratesLoadNotice.value).toContain("常用法定税率");

    // 2nd attempt: network throw -> retries, ratesLoaded still false
    await bindings.loadVatRateOptions();
    expect(apiMocks.apiFetch).toHaveBeenCalledTimes(2);
    expect(bindings.ratesLoaded.value).toBe(false);
    expect(bindings.ratesLoadNotice.value).toBeTruthy();

    // 3rd attempt: success -> merges custom rates and sets ratesLoaded = true
    await bindings.loadVatRateOptions();
    expect(apiMocks.apiFetch).toHaveBeenCalledTimes(3);
    expect(bindings.ratesLoaded.value).toBe(true);
    expect(bindings.ratesLoadNotice.value).toBe("");
    expect(bindings.rateOptions.value[0]).toEqual({ value: "5", label: "5%（简易征收）" });

    // 4th attempt: already loaded -> does not refetch
    await bindings.loadVatRateOptions();
    expect(apiMocks.apiFetch).toHaveBeenCalledTimes(3);

    scope.stop();
  });
});
