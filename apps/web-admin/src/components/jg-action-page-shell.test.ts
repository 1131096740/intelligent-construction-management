import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h } from "vue";
import { routerKey } from "vue-router";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import { createMobileShellHeaderController, mobileShellHeaderKey } from "../lib/mobile-shell-header";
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
    app.component("t-skeleton", defineComponent({ setup: () => () => h("div") }));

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
    app.component("t-skeleton", defineComponent({ setup: () => () => h("div") }));

    await renderToString(app);
    expect(capturedClicks).toHaveLength(1);
    capturedClicks[0]();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  it("renders form skeleton cards when loading=true and replaces body slot cleanly", async () => {
    capturedClicks.length = 0;
    const skeletonCalls: Array<{ animation: string; loading: boolean }> = [];
    const TSkeletonStub = defineComponent({
      name: "TSkeleton",
      props: {
        animation: { type: String, default: "" },
        loading: { type: Boolean, default: false }
      },
      setup(props) {
        skeletonCalls.push({ animation: props.animation, loading: props.loading });
        return () => h("div", { class: "t-skeleton-stub", "data-animation": props.animation });
      }
    });

    const app = createSSRApp(
      defineComponent({
        render() {
          return h(
            JgActionPageShell,
            {
              title: "新建费用申请",
              loading: true,
              loadingLabel: "正在准备费用表单…"
            },
            {
              default: () => h("div", { class: "real-form-body" }, "真实表单正文")
            }
          );
        }
      })
    );
    app.component("t-button", TButtonStub);
    app.component("t-tag", defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }));
    app.component("t-skeleton", TSkeletonStub);

    const html = await renderToString(app);
    expect(html).toContain("jg-action-page__skeleton");
    expect(html).toContain("正在准备费用表单…");
    expect(html).toContain('data-animation="gradient"');
    expect(html).not.toContain("real-form-body");
    expect(skeletonCalls.length).toBeGreaterThanOrEqual(2);
    expect(skeletonCalls.every((call) => call.animation === "gradient" && call.loading)).toBe(true);
  });

  it("flattens #footer without jg-surface-panel wrapper when stickyFooter=true while keeping default footer box backward compatible", async () => {
    const stickyApp = createSSRApp(
      defineComponent({
        render() {
          return h(
            JgActionPageShell,
            {
              title: "吸底表单",
              stickyFooter: true
            },
            {
              default: () => h("div", "表单内容"),
              footer: () => h("div", { class: "custom-sticky-bar" }, "吸底操作栏")
            }
          );
        }
      })
    );
    stickyApp.component("t-button", TButtonStub);
    stickyApp.component("t-tag", defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }));
    stickyApp.component("t-skeleton", defineComponent({ setup: () => () => h("div") }));
    const stickyHtml = await renderToString(stickyApp);
    expect(stickyHtml).toContain("jg-action-page--sticky-footer");
    expect(stickyHtml).toContain("custom-sticky-bar");
    expect(stickyHtml).not.toContain("jg-action-page__footer");

    const defaultApp = createSSRApp(
      defineComponent({
        render() {
          return h(
            JgActionPageShell,
            {
              title: "默认页脚表单"
            },
            {
              default: () => h("div", "表单内容"),
              footer: () => h("div", { class: "default-footer-btn" }, "提交")
            }
          );
        }
      })
    );
    defaultApp.component("t-button", TButtonStub);
    defaultApp.component("t-tag", defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }));
    defaultApp.component("t-skeleton", defineComponent({ setup: () => () => h("div") }));
    const defaultHtml = await renderToString(defaultApp);
    expect(defaultHtml).toContain("jg-action-page__footer jg-surface-panel");
    expect(defaultHtml).toContain("default-footer-btn");
  });

  it("registers header metadata into mobile shell context and hides duplicate mobile H1/back button via sr-only rules", async () => {
    const controller = createMobileShellHeaderController();
    const app = createSSRApp(JgActionPageShell, {
      title: "新建费用申请",
      subtitle: "按项目填写报销明细",
      backTo: "/费用与报销工作台",
      backLabel: "返回报销工作台"
    });
    app.provide(mobileShellHeaderKey, controller);
    app.component("t-button", TButtonStub);
    app.component("t-tag", defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }));
    app.component("t-skeleton", defineComponent({ setup: () => () => h("div") }));

    const html = await renderToString(app);
    expect(html).toContain("jg-action-page__nav--back-only");
    expect(html).toContain("jg-action-page__header--title-only");
    expect(controller.current.value).toMatchObject({
      title: "新建费用申请",
      backTo: "/费用与报销工作台",
      backLabel: "返回报销工作台",
      hasBack: true
    });

    const source = readFileSync(new URL("./JgActionPageShell.vue", import.meta.url), "utf8");
    expect(source).toContain("useMobileShellHeader");
    expect(source).toContain(".jg-action-page__back-btn");
    expect(source).toContain("clip-path: inset(50%);");
  });
});
