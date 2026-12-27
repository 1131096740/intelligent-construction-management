import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, createSSRApp, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { renderToString } from "vue/server-renderer";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import JgFormActionBar, { normalizeFormActionBarMissingItems } from "./JgFormActionBar.vue";
import * as jgAmountConfig from "./jg-amount.config";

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

  it("splits draftDisabled and primaryDisabled independently so draft conflict never locks formal submit", async () => {
    const conflictCaptured: CapturedButton[] = [];
    const conflictApp = createSSRApp(JgFormActionBar, {
      draftDisabled: true,
      primaryDisabled: false
    });
    conflictApp.component("t-button", createTButtonStub(conflictCaptured));
    await renderToString(conflictApp);
    expect(conflictCaptured[0]?.disabled).toBe(false);
    expect(conflictCaptured[1]?.disabled).toBe(true);
    expect(conflictCaptured[2]?.disabled).toBe(false);

    const submitBlockedCaptured: CapturedButton[] = [];
    const submitBlockedApp = createSSRApp(JgFormActionBar, {
      draftDisabled: false,
      primaryDisabled: true
    });
    submitBlockedApp.component("t-button", createTButtonStub(submitBlockedCaptured));
    await renderToString(submitBlockedApp);
    expect(submitBlockedCaptured[0]?.disabled).toBe(false);
    expect(submitBlockedCaptured[1]?.disabled).toBe(false);
    expect(submitBlockedCaptured[2]?.disabled).toBe(true);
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

  it("adheres to sticky bar tokens, upward shadow, soft-keyboard static fallback, anti-clip two-row mobile layout, >=44px mobile touch height, and zero warning buttons", () => {
    const sfc = readFileSync(new URL("./JgFormActionBar.vue", import.meta.url), "utf8");
    expect(sfc).toContain("position: sticky;");
    expect(sfc).toContain("bottom: 0;");
    expect(sfc).toContain("z-index: var(--jg-z-sticky-bar);");
    expect(sfc).toContain("box-shadow: var(--jg-shadow-sticky-bottom);");
    expect(sfc).toContain('html[data-keyboard="open"]');
    expect(sfc).toContain("position: static;");
    expect(sfc).toContain("margin-inline: calc(var(--jg-layout-content-padding-compact) * -1);");
    expect(sfc).toContain("var(--jg-mobile-sticky-safe-bottom, 0px)");
    expect(sfc).toContain("min-height: 44px;");
    expect(sfc).toContain("flex-direction: column;");
    expect(sfc).not.toContain("order: -1");
    expect(sfc).not.toContain('theme="warning"');
  });

  it("makes mobile '差 N 项' interactive to open missing-items sheet and locate missing fields with backward-compatible callers", async () => {
    expect(normalizeFormActionBarMissingItems(undefined, "报销事由、明细金额", 2)).toEqual([
      { label: "报销事由" },
      { label: "明细金额" }
    ]);
    expect(normalizeFormActionBarMissingItems(undefined, "", 1)).toEqual([
      { label: "请向上核对带红色星号（*）的必填项" }
    ]);

    type Node = {
      tag: string;
      text: string;
      props: Record<string, unknown>;
      children: Node[];
      parent: Node | null;
    };
    const makeNode = (tag: string, text = ""): Node => ({
      tag,
      text,
      props: {},
      children: [],
      parent: null
    });
    const walk = (node: Node): Node[] => [node, ...node.children.flatMap(walk)];
    const textOf = (node: Node): string =>
      node.tag === "text" ? node.text : node.text + node.children.map(textOf).join("");
    const clientRenderer = createRenderer<Node, Node>({
      createElement: makeNode,
      createText: (t) => makeNode("text", t),
      createComment: (t) => makeNode("comment", t),
      insert: (child, parent) => {
        child.parent = parent;
        parent.children.push(child);
      },
      remove: (child) => {
        if (child.parent) {
          child.parent.children = child.parent.children.filter((item) => item !== child);
          child.parent = null;
        }
      },
      setText: (n, t) => { n.text = t; },
      setElementText: (n, t) => { n.text = t; },
      parentNode: (n) => n.parent,
      nextSibling: () => null,
      patchProp: (n, key, _old, val) => { n.props[key] = val; }
    });

    const compileSfc = (file: string, deps: Record<string, unknown> = {}) => {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      const { descriptor } = parse(src, { filename: file });
      const script = compileScript(descriptor, { id: file.replace(/[^a-zA-Z0-9_-]/g, "_"), inlineTemplate: true });
      const js = ts.transpileModule(script.content, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
      }).outputText;
      const exports = {} as { default: Vue.Component };
      new Function("require", "exports", js)((name: string) => {
        if (name === "vue") return Vue;
        if (Object.hasOwn(deps, name)) return deps[name];
        throw new Error(`Unexpected dependency: ${name}`);
      }, exports);
      return exports.default;
    };

    const JgAmountClient = compileSfc("./JgAmount.vue", {
      "./jg-amount.config": jgAmountConfig,
      "./JgCopyText.vue": { default: defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }) }
    });
    const JgFormActionBarClient = compileSfc("./JgFormActionBar.vue", {
      "./JgAmount.vue": { default: JgAmountClient }
    });

    const onMissingClick = vi.fn();
    const onLocateMissing = vi.fn();
    const onLocateCustom = vi.fn();
    const root = makeNode("root");
    const app = clientRenderer.createApp(
      defineComponent({
        render: () =>
          h(JgFormActionBarClient, {
            missingCount: 2,
            missingSummary: "报销事由、明细金额",
            missingItems: [
              { label: "报销事由", fieldId: "reason-field", onLocate: onLocateCustom },
              { label: "明细金额" }
            ],
            onMissingClick,
            onLocateMissing
          })
      })
    );
    app.component(
      "TButton",
      defineComponent({
        inheritAttrs: false,
        emits: ["click"],
        setup(_, { attrs, slots, emit }) {
          return () => h("t-button", { ...attrs, onClick: () => emit("click") }, slots.default?.());
        }
      })
    );
    app.component(
      "TDialog",
      defineComponent({
        inheritAttrs: false,
        props: { visible: Boolean, header: String },
        setup(props, { attrs, slots }) {
          return () => (props.visible ? h("t-dialog", { ...attrs, header: props.header }, slots.default?.()) : null);
        }
      })
    );
    app.mount(root);

    const trigger = walk(root).find((n) => n.props["data-testid"] === "jg-form-action-bar-missing-trigger")!;
    expect(trigger.props.role).toBe("button");
    expect(walk(root).find((n) => n.props["data-testid"] === "jg-form-action-bar-missing-dialog")).toBeUndefined();

    // Tap '差 2 项 ›' -> opens missing items sheet
    (trigger.props.onClick as () => void)();
    await nextTick();
    expect(onMissingClick).toHaveBeenCalledTimes(1);

    const dialog = walk(root).find((n) => n.props["data-testid"] === "jg-form-action-bar-missing-dialog")!;
    expect(dialog).toBeDefined();
    expect(textOf(dialog)).toContain("报销事由");
    expect(textOf(dialog)).toContain("明细金额");

    // Tap first missing item -> invokes custom locator, emits locate-missing, closes dialog
    const locateFirst = walk(dialog).find((n) => n.props["data-testid"] === "jg-form-action-bar-locate-first")!;
    (locateFirst.props.onClick as () => void)();
    await nextTick();
    expect(onLocateCustom).toHaveBeenCalledTimes(1);
    expect(onLocateMissing).toHaveBeenCalledWith({
      item: { label: "报销事由", fieldId: "reason-field", onLocate: onLocateCustom },
      index: 0
    });
    expect(walk(root).find((n) => n.props["data-testid"] === "jg-form-action-bar-missing-dialog")).toBeUndefined();

    app.unmount();
  });
});
