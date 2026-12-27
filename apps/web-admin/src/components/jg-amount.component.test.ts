import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import {
  resolveJgAmountSizeClass,
  resolveJgAmountToneClass,
  resolveJgAmountView
} from "./jg-amount.config";
import JgAmount from "./JgAmount.vue";

const TTooltipStub = defineComponent({
  name: "TTooltip",
  props: { content: { type: String, default: "" } },
  setup(props, { slots }) {
    return () => h("span", { "data-tooltip": props.content }, slots.default?.());
  }
});

const TButtonStub = defineComponent({
  name: "TButton",
  props: {
    ariaLabel: { type: String, default: "" },
    title: { type: String, default: "" }
  },
  setup(props, { slots }) {
    return () =>
      h("span", { class: "t-button-stub", title: props.title, "aria-label": props.ariaLabel }, slots.default?.());
  }
});

describe("JgAmount", () => {
  it("formats trailing-zero yuan and cents inputs as 2-decimal grouped currency", () => {
    expect(resolveJgAmountView({ value: "1320000" })).toMatchObject({
      displayText: "¥1,320,000.00",
      hasSubCentPrecision: false,
      isZero: false,
      isNegative: false,
      tooltipText: undefined,
      copyValue: "1320000.00"
    });
    expect(resolveJgAmountView({ value: "1320000.0000" })).toMatchObject({
      displayText: "¥1,320,000.00",
      hasSubCentPrecision: false,
      tooltipText: undefined
    });
    expect(resolveJgAmountView({ cents: "132000000" })).toMatchObject({
      displayText: "¥1,320,000.00",
      hasSubCentPrecision: false,
      copyValue: "1320000.00"
    });
    expect(resolveJgAmountView({ value: "12345678901234567890", unit: "cents" })).toMatchObject({
      displayText: "¥123,456,789,012,345,678.90",
      isZero: false
    });
    expect(resolveJgAmountView({ cents: "-123450" })).toMatchObject({
      displayText: "−¥1,234.50",
      isNegative: true,
      copyValue: "-1234.50"
    });
  });

  it("shows ≈ badge and exact 4-digit tooltip only when non-zero sub-cent digits exist", () => {
    const subCent = resolveJgAmountView({ value: "1320000.1234" });
    expect(subCent.hasSubCentPrecision).toBe(true);
    expect(subCent.displayText).toBe("¥1,320,000.12");
    expect(subCent.exactText).toBe("¥1,320,000.1234");
    expect(subCent.tooltipText).toBe("精确金额：¥1,320,000.1234");
    expect(subCent.copyValue).toBe("1320000.1234");

    const halfUp = resolveJgAmountView({ value: "99.995" });
    expect(halfUp.displayText).toBe("¥100.00");
    expect(halfUp.exactText).toBe("¥99.9950");

    const tinyNonZero = resolveJgAmountView({ value: "0.0049" });
    expect(tinyNonZero.isZero).toBe(false);
    expect(tinyNonZero.hasSubCentPrecision).toBe(true);
    expect(tinyNonZero.displayText).toBe("¥0.00");
    expect(tinyNonZero.exactText).toBe("¥0.0049");

    const negativeTiny = resolveJgAmountView({ value: "-0.0049" });
    expect(negativeTiny.isZero).toBe(false);
    expect(negativeTiny.isNegative).toBe(true);
    expect(negativeTiny.displayText).toBe("¥0.00");
    expect(negativeTiny.exactText).toBe("−¥0.0049");
  });

  it("forces zero, negative-zero, and empty values to neutral gray tone even when tone='risk'", () => {
    for (const input of [{ value: "0" }, { value: "0.0000" }, { value: "-0.0000" }, { cents: "0" }, { value: null }, { value: "" }]) {
      const view = resolveJgAmountView(input);
      expect(resolveJgAmountToneClass(view, "risk")).toBe("jg-amount--zero");
      expect(resolveJgAmountToneClass(view, "inflow")).toBe("jg-amount--zero");
    }
    const zeroView = resolveJgAmountView({ value: "-0.0000" });
    expect(zeroView.displayText).toBe("¥0.00");
    expect(zeroView.isNegative).toBe(false);
    expect(resolveJgAmountView({ value: null }).displayText).toBe("—");
  });

  it("exposes signText, symbolText, integerText, fractionText, suffixText, numberText parts and resolves size classes", () => {
    expect(resolveJgAmountView({ value: "1320000" })).toMatchObject({
      signText: "",
      symbolText: "¥",
      integerText: "1,320,000",
      fractionText: ".00",
      suffixText: "",
      numberText: "1,320,000.00"
    });
    expect(resolveJgAmountView({ cents: "-123450" })).toMatchObject({
      signText: "−",
      symbolText: "¥",
      integerText: "1,234",
      fractionText: ".50",
      suffixText: "",
      numberText: "1,234.50"
    });
    expect(resolveJgAmountView({ value: "88.5", prefix: "" })).toMatchObject({
      signText: "",
      symbolText: "",
      integerText: "88",
      fractionText: ".50",
      suffixText: "",
      numberText: "88.50"
    });
    expect(resolveJgAmountView({ value: "1320000.5", hideSymbol: true })).toMatchObject({
      signText: "",
      symbolText: "",
      integerText: "1,320,000",
      fractionText: ".50",
      suffixText: "",
      numberText: "1,320,000.50",
      displayText: "1,320,000.50",
      copyValue: "1320000.50"
    });
    expect(resolveJgAmountView({ value: null })).toMatchObject({
      signText: "",
      symbolText: "",
      integerText: "—",
      fractionText: "",
      suffixText: "",
      numberText: "—"
    });
    expect(resolveJgAmountSizeClass(undefined)).toBeUndefined();
    expect(resolveJgAmountSizeClass("body")).toBe("jg-amount--size-body");
    expect(resolveJgAmountSizeClass("summary")).toBe("jg-amount--size-summary");
    expect(resolveJgAmountSizeClass("hero")).toBe("jg-amount--size-hero");
  });

  it("formats unit='wan' with pure BigInt half-up rounding and zero floating-point error", () => {
    expect(resolveJgAmountView({ value: "1320000", unit: "wan" })).toMatchObject({
      signText: "",
      symbolText: "¥",
      integerText: "132",
      fractionText: ".00",
      suffixText: "万",
      numberText: "132.00",
      displayText: "¥132.00万",
      exactText: "¥1,320,000.00",
      tooltipText: "精确金额：¥1,320,000.00",
      copyValue: "1320000.00",
      hasSubCentPrecision: false,
      isZero: false
    });
    expect(resolveJgAmountView({ value: "1320000", unit: "wan", hideSymbol: true })).toMatchObject({
      symbolText: "",
      integerText: "132",
      fractionText: ".00",
      suffixText: "万",
      displayText: "132.00万",
      exactText: "¥1,320,000.00"
    });
    expect(resolveJgAmountView({ value: "1325650", unit: "wan", hideSymbol: true })).toMatchObject({
      integerText: "132",
      fractionText: ".57",
      suffixText: "万",
      displayText: "132.57万",
      exactText: "¥1,325,650.00"
    });
    expect(resolveJgAmountView({ cents: "-132565000", unit: "wan" })).toMatchObject({
      signText: "−",
      symbolText: "¥",
      integerText: "132",
      fractionText: ".57",
      suffixText: "万",
      displayText: "−¥132.57万",
      exactText: "−¥1,325,650.00",
      copyValue: "-1325650.00",
      isNegative: true
    });
    expect(resolveJgAmountView({ value: "12345678901234567890", unit: "wan", hideSymbol: true })).toMatchObject({
      integerText: "1,234,567,890,123,456",
      fractionText: ".79",
      suffixText: "万",
      displayText: "1,234,567,890,123,456.79万"
    });
    expect(resolveJgAmountView({ value: "0", unit: "wan", hideSymbol: true })).toMatchObject({
      integerText: "0",
      fractionText: ".00",
      suffixText: "万",
      displayText: "0.00万",
      isZero: true,
      tooltipText: undefined
    });
  });

  it("renders SSR markup with approx marker, symbol/fraction/suffix spans, hideSymbol, unit='wan', and unified success-ink green", async () => {
    const app = createSSRApp(JgAmount, {
      value: "1320000.1234",
      tone: "inflow",
      size: "hero",
      copyable: true
    });
    app.component("t-tooltip", TTooltipStub);
    app.component("t-button", TButtonStub);
    const html = await renderToString(app);
    const plainText = html.replace(/<[^>]+>/g, "");
    expect(html).toContain("≈");
    expect(html).toMatch(
      /<span class="jg-amount__symbol"[^>]*>¥<\/span>1,320,000<span class="jg-amount__fraction"[^>]*>\.12<\/span>/
    );
    expect(plainText).toContain("¥1,320,000.12");
    expect(html).toContain("精确金额：¥1,320,000.1234");
    expect(html).toContain("jg-amount--inflow");
    expect(html).toContain("jg-amount--size-hero");
    expect(html).toContain("t-button-stub");

    const zeroApp = createSSRApp(JgAmount, { value: "0.0000", tone: "risk", size: "summary" });
    zeroApp.component("t-tooltip", TTooltipStub);
    zeroApp.component("t-button", TButtonStub);
    const zeroHtml = await renderToString(zeroApp);
    expect(zeroHtml).toMatch(
      /<span class="jg-amount__symbol"[^>]*>¥<\/span>0<span class="jg-amount__fraction"[^>]*>\.00<\/span>/
    );
    expect(zeroHtml.replace(/<[^>]+>/g, "")).toContain("¥0.00");
    expect(zeroHtml).toContain("jg-amount--zero");
    expect(zeroHtml).toContain("jg-amount--size-summary");
    expect(zeroHtml).not.toContain("jg-amount--risk");
    expect(zeroHtml).not.toContain("≈");

    const negApp = createSSRApp(JgAmount, { cents: "-123450", size: "body" });
    negApp.component("t-tooltip", TTooltipStub);
    negApp.component("t-button", TButtonStub);
    const negHtml = await renderToString(negApp);
    expect(negHtml).toContain("−");
    expect(negHtml).toMatch(
      /<span class="jg-amount__symbol"[^>]*>¥<\/span>1,234<span class="jg-amount__fraction"[^>]*>\.50<\/span>/
    );
    expect(negHtml.replace(/<[^>]+>/g, "")).toContain("−¥1,234.50");
    expect(negHtml).toContain("jg-amount--size-body");

    const wanApp = createSSRApp(JgAmount, {
      value: "1320000",
      unit: "wan",
      hideSymbol: true,
      size: "hero"
    });
    wanApp.component("t-tooltip", TTooltipStub);
    wanApp.component("t-button", TButtonStub);
    const wanHtml = await renderToString(wanApp);
    expect(wanHtml).not.toContain("jg-amount__symbol");
    expect(wanHtml).toMatch(
      /132<span class="jg-amount__fraction"[^>]*>\.00<\/span><span class="jg-amount__suffix"[^>]*>万<\/span>/
    );
    expect(wanHtml.replace(/<[^>]+>/g, "")).toContain("132.00万");

    const noSymbolApp = createSSRApp(JgAmount, { value: "58000.25", hideSymbol: true });
    noSymbolApp.component("t-tooltip", TTooltipStub);
    noSymbolApp.component("t-button", TButtonStub);
    const noSymbolHtml = await renderToString(noSymbolApp);
    expect(noSymbolHtml).not.toContain("jg-amount__symbol");
    expect(noSymbolHtml).not.toContain("¥");
    expect(noSymbolHtml.replace(/<[^>]+>/g, "")).toContain("58,000.25");

    const sfcSource = readFileSync(new URL("./JgAmount.vue", import.meta.url), "utf8");
    expect(sfcSource).toContain("var(--jg-status-success-ink)");
    expect(sfcSource).not.toContain("var(--jg-color-success)");
    expect(sfcSource).toContain("var(--jg-letter-spacing-display)");
    expect(sfcSource).toContain("font-size: 0.88em;");
    expect(sfcSource).toContain("margin-inline-end: 0.08em;");
    expect(sfcSource).toContain(".jg-amount__fraction");
    expect(sfcSource).toContain("color: var(--jg-color-text-tertiary);");
    expect(sfcSource).toMatch(
      /\.jg-amount--size-hero\s+\.jg-amount__symbol\s*\{[^}]*font-size:\s*0\.62em;[^}]*font-weight:\s*var\(--jg-font-weight-medium\);[^}]*color:\s*var\(--jg-color-text-secondary\);[^}]*margin-inline-end:\s*0\.08em;/s
    );
    expect(sfcSource).toMatch(
      /\.jg-amount--size-hero\s+\.jg-amount__fraction\s*\{[^}]*font-size:\s*0\.62em;[^}]*font-weight:\s*var\(--jg-font-weight-semibold\);[^}]*color:\s*var\(--jg-color-text-tertiary\);/s
    );
  });
});
