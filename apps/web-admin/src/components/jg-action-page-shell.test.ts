import { createSSRApp, defineComponent, h } from "vue";
import { routerKey } from "vue-router";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import JgActionPageShell from "./JgActionPageShell.vue";

const capturedClicks: Array<() => void> = [];

const TButtonStub = defineComponent({
  name: "TButton",
  props: {
    disabled: { type: Boolean, default: false }
  },
  emits: ["click"],
  setup(_props, { slots, emit }) {
    capturedClicks.push(() => emit("click"));
    return () =>
      h(
        "button",
        {
          type: "button",
          class: "t-button-stub"
        },
        slots.default?.()
      );
  }
});

describe("JgActionPageShell backTo navigation fallback", () => {
  it("pushes backTo via router when no @back listener is attached", async () => {
    capturedClicks.length = 0;
    const push = vi.fn();
    const app = createSSRApp(JgActionPageShell, {
      title: "登记银行扣费",
      backTo: "/资金账户",
      backLabel: "返回资金账户"
    });
    app.provide(routerKey, { push } as never);
    app.component("t-button", TButtonStub);
    app.component("t-tag", defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }));

    const html = await renderToString(app);
    expect(html).toContain("返回资金账户");
    expect(capturedClicks).toHaveLength(1);
    capturedClicks[0]();
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/资金账户");
  });

  it("emits @back without auto-pushing backTo when an explicit @back listener is attached", async () => {
    capturedClicks.length = 0;
    const push = vi.fn();
    const onBack = vi.fn();
    const app = createSSRApp(JgActionPageShell, {
      title: "自定义返回",
      backTo: "/资金账户",
      onBack
    });
    app.provide(routerKey, { push } as never);
    app.component("t-button", TButtonStub);
    app.component("t-tag", defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }));

    await renderToString(app);
    expect(capturedClicks).toHaveLength(1);
    capturedClicks[0]();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });
});
