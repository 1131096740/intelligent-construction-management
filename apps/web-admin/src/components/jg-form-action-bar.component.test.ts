import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import JgFormActionBar from "./JgFormActionBar.vue";

interface CapturedButton {
  label: string;
  theme: string;
  variant: string;
  disabled: boolean;
  loading: boolean;
  trigger: () => void;
}

function createTButtonStub(captured: CapturedButton[]) {
  return defineComponent({
    name: "TButton",
    props: {
      theme: { type: String, default: "default" },
      variant: { type: String, default: "base" },
      disabled: { type: Boolean, default: false },
      loading: { type: Boolean, default: false }
    },
    emits: ["click"],
    setup(props, { slots, emit, attrs }) {
      return () => {
        const children = slots.default?.();
        const label = children
          ?.map((node) => (typeof node.children === "string" ? node.children.trim() : ""))
          .join("")
          .trim() ?? "";
        captured.push({
          label,
          theme: props.theme,
          variant: props.variant,
          disabled: props.disabled,
          loading: props.loading,
          trigger: () => emit("click")
        });
        return h(
          "button",
          {
            type: "button",
            class: ["t-button-stub", attrs.class],
            "data-theme": props.theme,
            "data-variant": props.variant,
            disabled: props.disabled || undefined
          },
          children
        );
      };
    }
  });
}

describe("JgFormActionBar", () => {
  it("enforces strict button order (取消 outline -> 保存草稿 outline -> 唯一主蓝按钮最右) and emits actions", async () => {
    const captured: CapturedButton[] = [];
    const onCancel = vi.fn();
    const onSaveDraft = vi.fn();
    const onSubmit = vi.fn();

    const app = createSSRApp(JgFormActionBar, {
      missingCount: 2,
      missingSummary: "报销事由、明细金额",
      amountText: "1250.50",
      draftHint: "仅存本机，点保存草稿才存系统",
      onCancel,
      onSaveDraft,
      onSubmit
    });
    app.component("t-button", createTButtonStub(captured));
    app.component("t-tooltip", defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }));

    const html = await renderToString(app);
    expect(html).toContain("本单合计");
    expect(html).toContain("1,250");
    expect(html).toContain(".50");
    expect(html).toContain("还差 2 项必填未完善");
    expect(html).toContain("报销事由、明细金额");
    expect(html).toContain("仅存本机，点保存草稿才存系统");

    expect(captured.map((b) => b.label)).toEqual(["取消", "保存草稿", "保存并提交审批"]);
    expect(captured[0]).toMatchObject({ theme: "default", variant: "outline" });
    expect(captured[1]).toMatchObject({ theme: "default", variant: "outline" });
    expect(captured[2]).toMatchObject({ theme: "primary", variant: "base" });

    captured[0]!.trigger();
    captured[1]!.trigger();
    captured[2]!.trigger();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSaveDraft).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("shows ready state when missingCount === 0 and formats amountCents via JgAmount", async () => {
    const captured: CapturedButton[] = [];
    const app = createSSRApp(JgFormActionBar, {
      missingCount: 0,
      amountCents: "350000",
      amountLabel: "申请总额",
      showDraft: false
    });
    app.component("t-button", createTButtonStub(captured));
    app.component("t-tooltip", defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }));

    const html = await renderToString(app);
    expect(html).toContain("申请总额");
    expect(html).toContain("3,500");
    expect(html).toContain(".00");
    expect(html).toContain("必填项已填写完整");
    expect(html).not.toContain("还差");
    expect(captured.map((b) => b.label)).toEqual(["取消", "保存并提交审批"]);
  });

  it("keeps cancel enabled when disabled=true (non-busy) and locks all actions when busy=true", async () => {
    const disabledCaptured: CapturedButton[] = [];
    const disabledApp = createSSRApp(JgFormActionBar, {
      disabled: true,
      busy: false
    });
    disabledApp.component("t-button", createTButtonStub(disabledCaptured));
    await renderToString(disabledApp);
    expect(disabledCaptured[0]?.disabled).toBe(false);
    expect(disabledCaptured[1]?.disabled).toBe(true);
    expect(disabledCaptured[2]?.disabled).toBe(true);

    const busyCaptured: CapturedButton[] = [];
    const busyApp = createSSRApp(JgFormActionBar, {
      busy: true,
      primaryLoading: true
    });
    busyApp.component("t-button", createTButtonStub(busyCaptured));
    await renderToString(busyApp);
    expect(busyCaptured[0]?.disabled).toBe(true);
    expect(busyCaptured[1]?.disabled).toBe(true);
    expect(busyCaptured[2]?.disabled).toBe(true);
    expect(busyCaptured[2]?.loading).toBe(true);
  });

  it("normalizes sign-before-symbol negative amounts (-¥1,200.00) cleanly", async () => {
    const captured: CapturedButton[] = [];
    const app = createSSRApp(JgFormActionBar, {
      amountText: "-¥1,200.00"
    });
    app.component("t-button", createTButtonStub(captured));
    app.component("t-tooltip", defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }));
    const html = await renderToString(app);
    expect(html).toContain("1,200");
    expect(html).toContain(".00");
    expect(html).not.toContain("-¥¥");
  });

  it("adheres to sticky bar tokens, soft-keyboard static fallback, slim full-bleed mobile single-row bar, >=44px mobile touch height, and zero warning buttons", () => {
    const sfc = readFileSync(new URL("./JgFormActionBar.vue", import.meta.url), "utf8");
    expect(sfc).toContain("position: sticky;");
    expect(sfc).toContain("bottom: 0;");
    expect(sfc).toContain("z-index: var(--jg-z-sticky-bar);");
    expect(sfc).toContain("box-shadow: var(--jg-shadow-sticky);");
    expect(sfc).toContain('html[data-keyboard="open"]');
    expect(sfc).toContain("position: static;");
    expect(sfc).toContain("margin-inline: calc(var(--jg-layout-content-padding-compact) * -1);");
    expect(sfc).toContain("var(--jg-mobile-sticky-safe-bottom, 0px)");
    expect(sfc).toContain("min-height: 44px;");
    expect(sfc).not.toContain("order: -1");
    expect(sfc).not.toContain('theme="warning"');
  });
});
