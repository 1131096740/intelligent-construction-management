import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import BusinessFeedback from "./BusinessFeedback.vue";

const TAlertStub = defineComponent({
  name: "TAlert",
  props: {
    theme: { type: String, default: "" },
    title: { type: String, default: "" },
    message: { type: String, default: "" }
  },
  setup(props, { slots }) {
    return () =>
      h("div", { class: "t-alert-stub", "data-theme": props.theme, "data-title": props.title }, [
        h("span", { class: "t-alert-stub__message" }, props.message),
        slots.operation?.()
      ]);
  }
});

const TTooltipStub = defineComponent({
  name: "TTooltip",
  setup(_props, { slots }) {
    return () => h("span", slots.default?.());
  }
});

const TButtonStub = defineComponent({
  name: "TButton",
  setup(_props, { slots }) {
    return () => h("span", { class: "t-button-stub" }, slots.default?.());
  }
});

describe("BusinessFeedback request trace ID rendering (#673)", () => {
  it("extracts REQ-ID into a quiet copyable trace bar beneath the alert", async () => {
    const app = createSSRApp(BusinessFeedback, {
      state: "error",
      title: "加载失败",
      description:
        "系统暂时无法完成操作，请稍后重试或联系管理员。（排障编号：REQ-9F3A2C，可截图发给管理员快速定位）"
    });
    app.component("t-alert", TAlertStub);
    app.component("t-tooltip", TTooltipStub);
    app.component("t-button", TButtonStub);

    const html = await renderToString(app);
    expect(html).toContain("系统暂时无法完成操作，请稍后重试或联系管理员。");
    expect(html).toContain("business-feedback__trace");
    expect(html).toContain("REQ-9F3A2C");
    expect(html).toContain("jg-copy-text");
  });

  it("omits trace bar for ordinary errors without a request ID", async () => {
    const app = createSSRApp(BusinessFeedback, {
      state: "error",
      title: "提交失败",
      description: "合同 HT-2026-001 尚未完成双签归档，暂不可发起结算"
    });
    app.component("t-alert", TAlertStub);
    app.component("t-tooltip", TTooltipStub);
    app.component("t-button", TButtonStub);

    const html = await renderToString(app);
    expect(html).toContain("合同 HT-2026-001 尚未完成双签归档，暂不可发起结算");
    expect(html).not.toContain("business-feedback__trace");
  });
});
