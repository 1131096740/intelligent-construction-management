import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import MoneyInput from "./MoneyInput.vue";
import YuanMoneyInput from "./YuanMoneyInput.vue";

const TInputStub = defineComponent({
  name: "TInput",
  props: {
    modelValue: { type: String, default: "" },
    inputmode: { type: String, default: "" },
    tips: { type: String, default: "" },
    status: { type: String, default: "" },
    suffix: { type: String, default: "" }
  },
  setup(props, { slots }) {
    return () =>
      h("div", { class: "t-input-stub", "data-inputmode": props.inputmode, "data-value": props.modelValue }, [
        slots.suffix?.()
      ]);
  }
});

describe("MoneyInput and YuanMoneyInput RMB uppercase hints", () => {
  it("renders inputmode=decimal and RMB uppercase + wan scale hint when amount >= 1000 yuan", async () => {
    const app = createSSRApp(MoneyInput, {
      modelValue: "125000",
      label: "付款金额"
    });
    app.component("t-input", TInputStub);

    const html = await renderToString(app);
    expect(html).toContain('data-inputmode="decimal"');
    expect(html).toContain("人民币大写：壹拾贰万伍仟元整 · 约 12.50 万元");
  });

  it("suppresses RMB hint below 1000 yuan or when showRmbHint is false", async () => {
    const smallApp = createSSRApp(MoneyInput, {
      modelValue: "888.50",
      label: "小额费用"
    });
    smallApp.component("t-input", TInputStub);
    expect(await renderToString(smallApp)).not.toContain("人民币大写");

    const hiddenApp = createSSRApp(MoneyInput, {
      modelValue: "125000",
      label: "付款金额",
      showRmbHint: false
    });
    hiddenApp.component("t-input", TInputStub);
    expect(await renderToString(hiddenApp)).not.toContain("人民币大写");
  });

  it("renders RMB uppercase hint for YuanMoneyInput from cents value", async () => {
    const app = createSSRApp(YuanMoneyInput, {
      modelValue: "123456789"
    });
    app.component("t-input", TInputStub);

    const html = await renderToString(app);
    expect(html).toContain('data-inputmode="decimal"');
    expect(html).toContain("人民币大写：壹佰贰拾叁万肆仟伍佰陆拾柒元捌角玖分 · 约 123.46 万元");
  });
});
