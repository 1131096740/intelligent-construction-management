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

  it("exposes signText, symbolText, numberText parts and resolves size classes", () => {
    expect(resolveJgAmountView({ value: "1320000" })).toMatchObject({
      signText: "",
      symbolText: "¥",
      numberText: "1,320,000.00"
    });
    expect(resolveJgAmountView({ cents: "-123450" })).toMatchObject({
      signText: "−",
      symbolText: "¥",
      numberText: "1,234.50"
    });
    expect(resolveJgAmountView({ value: "88.5", prefix: "" })).toMatchObject({
      signText: "",
      symbolText: "",
      numberText: "88.50"
    });
    expect(resolveJgAmountView({ value: null })).toMatchObject({
      signText: "",
      symbolText: "",
      numberText: "—"
    });
    expect(resolveJgAmountSizeClass(undefined)).toBeUndefined();
    expect(resolveJgAmountSizeClass("body")).toBe("jg-amount--size-body");
    expect(resolveJgAmountSizeClass("summary")).toBe("jg-amount--size-summary");
    expect(resolveJgAmountSizeClass("hero")).toBe("jg-amount--size-hero");
  });

  it("renders SSR markup with approx marker, symbol span, size class, copyable slot, and unified success-ink green", async () => {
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
    expect(html).toMatch(/<span class="jg-amount__symbol"[^>]*>¥<\/span>1,320,000\.12/);
    expect(plainText).toContain("¥1,320,000.12");
    expect(html).toContain("精确金额：¥1,320,000.1234");
    expect(html).toContain("jg-amount--inflow");
    expect(html).toContain("jg-amount--size-hero");
    expect(html).toContain("t-button-stub");

    const zeroApp = createSSRApp(JgAmount, { value: "0.0000", tone: "risk", size: "summary" });
    zeroApp.component("t-tooltip", TTooltipStub);
    zeroApp.component("t-button", TButtonStub);
    const zeroHtml = await renderToString(zeroApp);
    expect(zeroHtml).toMatch(/<span class="jg-amount__symbol"[^>]*>¥<\/span>0\.00/);
    expect(zeroHtml).toContain("jg-amount--zero");
    expect(zeroHtml).toContain("jg-amount--size-summary");
    expect(zeroHtml).not.toContain("jg-amount--risk");
    expect(zeroHtml).not.toContain("≈");

    const negApp = createSSRApp(JgAmount, { cents: "-123450", size: "body" });
    negApp.component("t-tooltip", TTooltipStub);
    negApp.component("t-button", TButtonStub);
    const negHtml = await renderToString(negApp);
    expect(negHtml).toContain("−");
    expect(negHtml).toMatch(/<span class="jg-amount__symbol"[^>]*>¥<\/span>1,234\.50/);
    expect(negHtml.replace(/<[^>]+>/g, "")).toContain("−¥1,234.50");
    expect(negHtml).toContain("jg-amount--size-body");

    const sfcSource = readFileSync(new URL("./JgAmount.vue", import.meta.url), "utf8");
    expect(sfcSource).toContain("var(--jg-status-success-ink)");
    expect(sfcSource).not.toContain("var(--jg-color-success)");
    expect(sfcSource).toContain("var(--jg-letter-spacing-display)");
    expect(sfcSource).toContain("font-size: 0.88em;");
    expect(sfcSource).toContain("margin-inline-end: 0.08em;");
  });
});
