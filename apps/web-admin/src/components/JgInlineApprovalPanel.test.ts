import { readFileSync } from "node:fs";
import * as sharedDomain from "@jiangkong/shared-domain";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import * as vueRouter from "vue-router";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as useUnsavedChangesGuardModule from "../lib/use-unsaved-changes-guard";
import * as imeModule from "../lib/ime";
import * as rmbUppercaseModule from "../lib/rmb-uppercase";
import {
  DEFAULT_SELF_REVIEW_MESSAGE,
  DEFAULT_SELF_REVIEW_QUICK_REASONS
} from "./ApprovalSelfReviewFields.vue";
import * as approvalSelfReviewConfig from "./approval-self-review.config";
import * as jgAmountConfig from "./jg-amount.config";
import * as jgStatusTagConfig from "./jg-status-tag.config";

interface TestNode {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
  scrollIntoView?: (options?: ScrollIntoViewOptions) => void;
}

const scrollIntoViewSpy = vi.fn();

const makeNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null,
  scrollIntoView: function (options?: ScrollIntoViewOptions) {
    scrollIntoViewSpy(this.props["data-testid"] ?? this.tag, options);
  }
});

const renderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent, anchor) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
    child.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index >= 0) {
      parent.children.splice(index, 0, child);
    } else {
      parent.children.push(child);
    }
  },
  remove: (child) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
      child.parent = null;
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
  },
  parentNode: (target) => target.parent,
  nextSibling: (target) => {
    const siblings = target.parent?.children ?? [];
    const index = siblings.indexOf(target);
    return index >= 0 ? (siblings[index + 1] ?? null) : null;
  },
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function walk(root: TestNode): TestNode[] {
  return [root, ...root.children.flatMap(walk)];
}

function textOf(node: TestNode): string {
  if (node.tag === "comment") return "";
  return node.tag === "text" ? node.text : node.text + node.children.map(textOf).join("");
}

function compileSfc(
  relativeFile: string,
  resolveDep?: (name: string) => unknown
): Vue.Component {
  const source = readFileSync(new URL(relativeFile, import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: relativeFile });
  const script = compileScript(descriptor, {
    id: relativeFile.replace(/[^a-zA-Z0-9_-]/g, "_"),
    inlineTemplate: true
  });
  const js = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", js)((name: string) => {
    if (name === "vue") return Vue;
    if (resolveDep) return resolveDep(name);
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

const pauseCountdownSpy = vi.fn();
const releaseModalCountdownHoldSpy = vi.fn();
const acquireModalCountdownHoldSpy = vi.fn(() => releaseModalCountdownHoldSpy);
const continuousApprovalSignalState = Vue.reactive({
  sameRecordNextStepSignal: 0,
  pauseCountdown: pauseCountdownSpy,
  acquireModalCountdownHold: acquireModalCountdownHoldSpy
});
const toastWarningSpy = vi.fn();
const ApprovalSelfReviewFieldsClient = compileSfc("./ApprovalSelfReviewFields.vue", (name: string) => {
  if (name === "../lib/ime") {
    return imeModule;
  }
  throw new Error(`Unexpected dependency in ApprovalSelfReviewFields: ${name}`);
});
const ApprovalSelfReviewFieldsModule = {
  __esModule: true,
  default: ApprovalSelfReviewFieldsClient,
  DEFAULT_SELF_REVIEW_MESSAGE,
  DEFAULT_SELF_REVIEW_QUICK_REASONS
};
const JgActionButtonClient = compileSfc("./JgActionButton.vue");
const JgStatusTagClient = compileSfc("./JgStatusTag.vue", (name: string) => {
  if (name === "./jg-status-tag.config") {
    return jgStatusTagConfig;
  }
  throw new Error(`Unexpected dependency in JgStatusTag: ${name}`);
});
const JgCopyTextStub = defineComponent({
  name: "JgCopyText",
  setup(_props, { slots }) {
    return () => h("span", slots.default?.());
  }
});
const JgAmountClient = compileSfc("./JgAmount.vue", (name: string) => {
  if (name === "./jg-amount.config") {
    return jgAmountConfig;
  }
  if (name === "./JgCopyText.vue") {
    return { __esModule: true, default: JgCopyTextStub };
  }
  throw new Error(`Unexpected dependency in JgAmount: ${name}`);
});
const JgSelfReviewConfirmDialogClient = compileSfc("./JgSelfReviewConfirmDialog.vue", (name: string) => {
  if (name === "@jiangkong/shared-domain") {
    return sharedDomain;
  }
  if (name === "./ApprovalSelfReviewFields.vue") {
    return ApprovalSelfReviewFieldsModule;
  }
  throw new Error(`Unexpected dependency in JgSelfReviewConfirmDialog: ${name}`);
});
const JgApprovalDecisionSheetClient = compileSfc("./JgApprovalDecisionSheet.vue", (name: string) => {
  if (name === "@jiangkong/shared-domain") {
    return sharedDomain;
  }
  if (name === "../lib/rmb-uppercase") {
    return rmbUppercaseModule;
  }
  if (name === "./ApprovalSelfReviewFields.vue") {
    return ApprovalSelfReviewFieldsModule;
  }
  if (name === "./JgActionButton.vue") {
    return { __esModule: true, default: JgActionButtonClient };
  }
  if (name === "./JgAmount.vue") {
    return { __esModule: true, default: JgAmountClient };
  }
  if (name === "./JgStatusTag.vue") {
    return { __esModule: true, default: JgStatusTagClient };
  }
  throw new Error(`Unexpected dependency in JgApprovalDecisionSheet: ${name}`);
});
const JgInlineApprovalPanelClient = compileSfc("./JgInlineApprovalPanel.vue", (name: string) => {
  if (name === "../stores/reactive-store") {
    return { getActiveStoreRegistry: () => ({}) };
  }
  if (name === "../stores/continuous-approval.store") {
    return { useContinuousApprovalStore: () => continuousApprovalSignalState };
  }
  if (name === "vue-router") {
    return vueRouter;
  }
  if (name === "../lib/use-unsaved-changes-guard") {
    return useUnsavedChangesGuardModule;
  }
  if (name === "../lib/feedback-toast") {
    return { toastWarning: toastWarningSpy };
  }
  if (name === "./ApprovalSelfReviewFields.vue") {
    return ApprovalSelfReviewFieldsModule;
  }
  if (name === "./JgActionButton.vue") {
    return { __esModule: true, default: JgActionButtonClient };
  }
  if (name === "./JgStatusTag.vue") {
    return { __esModule: true, default: JgStatusTagClient };
  }
  if (name === "./JgSelfReviewConfirmDialog.vue") {
    return { __esModule: true, default: JgSelfReviewConfirmDialogClient };
  }
  if (name === "./JgApprovalDecisionSheet.vue") {
    return { __esModule: true, default: JgApprovalDecisionSheetClient };
  }
  if (name === "./approval-self-review.config") {
    return approvalSelfReviewConfig;
  }
  throw new Error(`Unexpected dependency: ${name}`);
});

const TTagStub = defineComponent({
  name: "TTag",
  inheritAttrs: false,
  setup(_props, { attrs, slots }) {
    return () => h("t-tag", attrs, slots.default?.());
  }
});

const TAlertStub = defineComponent({
  name: "TAlert",
  inheritAttrs: false,
  props: {
    theme: { type: String, default: "info" },
    title: { type: String, default: "" },
    message: { type: String, default: "" }
  },
  setup(props, { attrs, slots }) {
    return () =>
      h("t-alert", { ...attrs, theme: props.theme, title: props.title, message: props.message }, [
        props.title ? h("span", props.title) : null,
        props.message ? h("span", props.message) : null,
        slots.default?.()
      ]);
  }
});

const focusControlSpy = vi.fn();

const TTextareaStub = defineComponent({
  name: "TTextarea",
  inheritAttrs: false,
  props: {
    modelValue: { type: String, default: "" },
    placeholder: { type: String, default: "" },
    disabled: { type: Boolean, default: false },
    status: { type: String, default: "default" }
  },
  emits: ["update:modelValue"],
  setup(props, { attrs, emit, expose }) {
    expose({
      focus: (options?: FocusOptions) => focusControlSpy(attrs["data-testid"] ?? "t-textarea", options)
    });
    return () =>
      h("t-textarea", {
        ...attrs,
        modelValue: props.modelValue,
        placeholder: props.placeholder,
        disabled: props.disabled,
        status: props.status,
        onInputValue: (val: string) => emit("update:modelValue", val)
      });
  }
});

let inputMountCounter = 0;

const TInputStub = defineComponent({
  name: "TInput",
  inheritAttrs: false,
  props: {
    modelValue: { type: String, default: "" },
    type: { type: String, default: "text" },
    size: { type: String, default: "medium" },
    clearable: { type: Boolean, default: false },
    placeholder: { type: String, default: "" },
    disabled: { type: Boolean, default: false },
    status: { type: String, default: "default" }
  },
  emits: ["update:modelValue", "enter"],
  setup(props, { attrs, emit, expose }) {
    const mountId = ++inputMountCounter;
    expose({
      focus: (options?: FocusOptions) => focusControlSpy(attrs["data-testid"] ?? "t-input", options)
    });
    return () =>
      h("t-input", {
        ...attrs,
        mountId,
        modelValue: props.modelValue,
        type: props.type,
        size: props.size,
        clearable: props.clearable,
        placeholder: props.placeholder,
        disabled: props.disabled,
        status: props.status,
        onInputValue: (val: string) => emit("update:modelValue", val),
        onTriggerEnter: (val: string, ctx?: { e?: KeyboardEvent }) => emit("enter", val, ctx)
      });
  }
});

const TButtonStub = defineComponent({
  name: "TButton",
  inheritAttrs: false,
  props: {
    theme: { type: String, default: "default" },
    variant: { type: String, default: "base" },
    size: { type: String, default: "medium" },
    loading: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false }
  },
  emits: ["click"],
  setup(props, { attrs, slots, emit }) {
    return () =>
      h(
        "t-button",
        {
          ...attrs,
          theme: props.theme,
          variant: props.variant,
          size: props.size,
          loading: props.loading,
          disabled: props.disabled,
          onClick: (event?: MouseEvent) => {
            if (!props.disabled && !props.loading) {
              emit("click", event ?? ({} as MouseEvent));
            }
          }
        },
        slots.default?.()
      );
  }
});

const TPopconfirmStub = defineComponent({
  name: "TPopconfirm",
  inheritAttrs: false,
  props: {
    visible: { type: Boolean, default: undefined },
    theme: { type: String, default: "default" },
    content: { type: String, default: "" },
    confirmBtn: { type: [String, Object], default: "" },
    cancelBtn: { type: [String, Object], default: "" }
  },
  emits: ["confirm", "cancel", "visible-change"],
  setup(props, { attrs, slots, emit }) {
    return () =>
      h(
        "t-popconfirm",
        {
          ...attrs,
          visible: props.visible,
          theme: props.theme,
          content: props.content,
          confirmBtn: props.confirmBtn,
          cancelBtn: props.cancelBtn,
          onTriggerConfirm: () => emit("confirm", { e: {} }),
          onTriggerCancel: () => emit("cancel", { e: {} }),
          onTriggerVisibleChange: (next: boolean) => emit("visible-change", next)
        },
        slots.default?.()
      );
  }
});

const TTooltipStub = defineComponent({
  name: "TTooltip",
  inheritAttrs: false,
  setup(_props, { attrs, slots }) {
    return () => h("t-tooltip", attrs, slots.default?.());
  }
});

const TRadioGroupStub = defineComponent({
  name: "TRadioGroup",
  inheritAttrs: false,
  props: {
    modelValue: { type: String, default: "applicant" },
    disabled: { type: Boolean, default: false }
  },
  emits: ["update:modelValue"],
  setup(props, { attrs, slots, emit }) {
    return () =>
      h(
        "t-radio-group",
        {
          ...attrs,
          modelValue: props.modelValue,
          disabled: props.disabled,
          onSelectValue: (val: string) => emit("update:modelValue", val)
        },
        slots.default?.()
      );
  }
});

const TRadioStub = defineComponent({
  name: "TRadio",
  inheritAttrs: false,
  props: {
    value: { type: String, default: "" }
  },
  setup(props, { attrs, slots }) {
    return () => h("t-radio", { ...attrs, value: props.value }, slots.default?.());
  }
});

const TDialogStub = defineComponent({
  name: "TDialog",
  inheritAttrs: false,
  props: {
    visible: { type: Boolean, default: false },
    attach: { type: String, default: "" },
    footer: { type: [Boolean, Object], default: false },
    zIndex: { type: Number, default: 2500 },
    destroyOnClose: { type: Boolean, default: false },
    closeBtn: { type: [Boolean, Object], default: true },
    closeOnOverlayClick: { type: Boolean, default: true },
    closeOnEscKeydown: { type: Boolean, default: true }
  },
  emits: ["update:visible", "close"],
  setup(props, { attrs, slots, emit }) {
    return () =>
      props.visible
        ? h(
            "t-dialog",
            {
              ...attrs,
              visible: props.visible,
              attach: props.attach,
              footer: props.footer,
              zIndex: props.zIndex,
              destroyOnClose: props.destroyOnClose,
              closeBtn: props.closeBtn,
              closeOnOverlayClick: props.closeOnOverlayClick,
              closeOnEscKeydown: props.closeOnEscKeydown,
              onTriggerVisibleChange: (next: boolean) => emit("update:visible", next)
            },
            [slots.header?.(), slots.default?.(), slots.footer?.()]
          )
        : null;
  }
});

function registerStubs(app: Vue.App) {
  app.component("TTag", TTagStub);
  app.component("TAlert", TAlertStub);
  app.component("TTextarea", TTextareaStub);
  app.component("TInput", TInputStub);
  app.component("TButton", TButtonStub);
  app.component("TPopconfirm", TPopconfirmStub);
  app.component("TTooltip", TTooltipStub);
  app.component("TRadioGroup", TRadioGroupStub);
  app.component("TRadio", TRadioStub);
  app.component("TDialog", TDialogStub);
}

function mountPanel(
  props: Record<string, unknown> = {},
  slots: Record<string, () => Vue.VNodeChild> = {}
) {
  const root = makeNode("root");
  const app = renderer.createApp(
    defineComponent({
      render: () => h(JgInlineApprovalPanelClient, props, slots)
    })
  );
  registerStubs(app);
  app.mount(root);
  return { root, app };
}

function mountDynamic(
  renderFn: () => Vue.VNodeChild,
  provideRoute?: Record<string, unknown>
) {
  const root = makeNode("root");
  const app = renderer.createApp(defineComponent({ render: renderFn }));
  if (provideRoute) {
    app.provide(vueRouter.routeLocationKey, provideRoute as unknown as vueRouter.RouteLocationNormalizedLoaded);
  }
  registerStubs(app);
  app.mount(root);
  return { root, app };
}

function findSelfReviewDialog(root: TestNode): TestNode | undefined {
  return walk(root).find(
    (node) => node.tag === "t-dialog" && node.props["data-testid"] === "jg-self-review-confirm-dialog"
  );
}

describe("JgInlineApprovalPanel", () => {
  it("renders title, node badge, next-step hint, slots, and wraps non-self-review approve button in t-popconfirm (zero regression)", () => {
    const { root, app } = mountPanel(
      {
        title: "付款审批办理",
        nodeLabel: "总经理审批",
        nextStepHint: "审批通过后进入已批待付，不代表已付款",
        showApprove: true,
        showReturn: true,
        showReject: true,
        approveConfirmText: "确认同意该笔付款审批？",
        approveConfirmBtn: "确认通过",
        testId: "payment-inline-approval"
      },
      {
        "header-extra": () => h("span", { class: "slot-header-extra" }, "加急单据"),
        extra: () => h("div", { class: "slot-extra" }, "办理岗位选择"),
        "actions-extra": () => h("span", { class: "slot-actions-extra" }, "转交他人")
      }
    );

    const section = walk(root).find((node) => node.tag === "section");
    expect(section?.props["data-testid"]).toBe("payment-inline-approval");
    expect(textOf(root)).toContain("付款审批办理");
    expect(textOf(root)).toContain("总经理审批");
    expect(textOf(root)).toContain("审批通过后进入已批待付，不代表已付款");
    expect(textOf(root)).toContain("加急单据");
    expect(textOf(root)).toContain("办理岗位选择");
    expect(textOf(root)).toContain("转交他人");

    const approvePopconfirm = walk(root).find(
      (node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "approve"
    );
    expect(approvePopconfirm).toBeDefined();
    expect(approvePopconfirm?.props.content).toBe("确认同意该笔付款审批？");
    expect(approvePopconfirm?.props.confirmBtn).toBe("确认通过");

    // Self-review hint, fields, and dialog are absent when requiresSelfReview is false
    expect(walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-self-review-hint")).toBeUndefined();
    expect(walk(root).find((node) => node.props["data-testid"] === "self-review-fields")).toBeUndefined();
    expect(findSelfReviewDialog(root)).toBeUndefined();
    app.unmount();
  });

  it("emits approve with trimmed internal comment on popconfirm confirm and supports v-model:comment", async () => {
    const onApprove = vi.fn();
    const { root, app } = mountPanel({
      showApprove: true,
      onApprove
    });

    const commentBox = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
    );
    expect(commentBox).toBeDefined();
    (commentBox!.props.onInputValue as (val: string) => void)("  审核无误，同意通过  ");
    await nextTick();

    const approvePopconfirm = walk(root).find(
      (node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "approve"
    );
    (approvePopconfirm!.props.onTriggerConfirm as () => void)();
    await nextTick();

    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledWith({
      comment: "审核无误，同意通过",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    app.unmount();

    // Controlled v-model:comment mode
    const boundComment = ref("初始意见");
    const onControlledApprove = vi.fn();
    const controlled = mountDynamic(() =>
      h(JgInlineApprovalPanelClient, {
        comment: boundComment.value,
        "onUpdate:comment": (val: string) => {
          boundComment.value = val;
        },
        onApprove: onControlledApprove
      })
    );

    const controlledTextarea = walk(controlled.root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
    );
    expect(controlledTextarea?.props.modelValue).toBe("初始意见");
    (controlledTextarea!.props.onInputValue as (val: string) => void)("已复核清单");
    await nextTick();
    expect(boundComment.value).toBe("已复核清单");

    const controlledConfirm = walk(controlled.root).find(
      (node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "approve"
    );
    (controlledConfirm!.props.onTriggerConfirm as () => void)();
    expect(onControlledApprove).toHaveBeenCalledWith({
      comment: "已复核清单",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    controlled.app.unmount();
  });

  it("validates non-empty comment inline before emitting return", async () => {
    const onReturn = vi.fn();
    const { root, app } = mountPanel({
      showReturn: true,
      onReturn
    });

    const returnBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "return"
    );
    expect(returnBtn).toBeDefined();

    // Empty comment -> blocked with inline alert
    (returnBtn!.props.onClick as () => void)();
    await nextTick();
    expect(onReturn).not.toHaveBeenCalled();
    const alert = walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-error");
    expect(alert?.props.message).toBe("请填写退回原因");

    // Fill comment -> clears error and emits return
    const commentBox = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
    );
    (commentBox!.props.onInputValue as (val: string) => void)("请补充结算明细附件");
    await nextTick();
    expect(walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-error")).toBeUndefined();

    (returnBtn!.props.onClick as () => void)();
    await nextTick();
    expect(onReturn).toHaveBeenCalledTimes(1);
    expect(onReturn).toHaveBeenCalledWith({
      comment: "请补充结算明细附件",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    app.unmount();
  });

  it("validates reject reason inline in both direct mode and rejectRequireConfirm popconfirm mode (unified @visible-change)", async () => {
    // 1. Direct reject (rejectRequireConfirm = false)
    const onDirectReject = vi.fn();
    const direct = mountPanel({
      showReject: true,
      rejectRequireConfirm: false,
      onReject: onDirectReject
    });

    const directRejectBtn = walk(direct.root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "reject"
    );
    (directRejectBtn!.props.onClick as () => void)();
    await nextTick();
    expect(onDirectReject).not.toHaveBeenCalled();
    expect(
      walk(direct.root).find((node) => node.props["data-testid"] === "jg-inline-approval-error")?.props.message
    ).toBe("请填写驳回原因");

    const directComment = walk(direct.root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
    );
    (directComment!.props.onInputValue as (val: string) => void)("合同超预算驳回");
    await nextTick();
    (directRejectBtn!.props.onClick as () => void)();
    await nextTick();
    expect(onDirectReject).toHaveBeenCalledTimes(1);
    expect(onDirectReject).toHaveBeenCalledWith({
      comment: "合同超预算驳回",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    direct.app.unmount();

    // 2. Popconfirm reject (rejectRequireConfirm = true)
    const onConfirmReject = vi.fn();
    const confirmed = mountPanel({
      showReject: true,
      rejectRequireConfirm: true,
      rejectConfirmText: "确认驳回终止本次审批？",
      rejectConfirmBtn: "确认驳回",
      onReject: onConfirmReject
    });

    const rejectPopconfirm = walk(confirmed.root).find(
      (node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "reject"
    );
    expect(rejectPopconfirm).toBeDefined();
    expect(rejectPopconfirm?.props.visible).toBe(false);

    // Attempting to open popconfirm with empty comment -> stays closed and shows error
    (rejectPopconfirm!.props.onTriggerVisibleChange as (v: boolean) => void)(true);
    await nextTick();
    expect(rejectPopconfirm?.props.visible).toBe(false);
    expect(onConfirmReject).not.toHaveBeenCalled();
    expect(
      walk(confirmed.root).find((node) => node.props["data-testid"] === "jg-inline-approval-error")?.props.message
    ).toBe("请填写驳回原因");

    // Direct confirm attempt while comment is empty is also blocked
    (rejectPopconfirm!.props.onTriggerConfirm as () => void)();
    await nextTick();
    expect(onConfirmReject).not.toHaveBeenCalled();

    // Provide comment -> popconfirm opens -> confirm emits reject
    const confirmComment = walk(confirmed.root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
    );
    (confirmComment!.props.onInputValue as (val: string) => void)("资料缺失，驳回终止");
    await nextTick();

    (rejectPopconfirm!.props.onTriggerVisibleChange as (v: boolean) => void)(true);
    await nextTick();
    expect(rejectPopconfirm?.props.visible).toBe(true);

    (rejectPopconfirm!.props.onTriggerConfirm as () => void)();
    await nextTick();
    expect(rejectPopconfirm?.props.visible).toBe(false);
    expect(onConfirmReject).toHaveBeenCalledTimes(1);
    expect(onConfirmReject).toHaveBeenCalledWith({
      comment: "资料缺失，驳回终止",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    confirmed.app.unmount();
  });

  it("uses refined Plan A modal for requiresSelfReview=true: omits inline fields & popconfirm, enforces pre-validation order, shows compact notice + action summary + quick reasons + IME-safe Enter", async () => {
    toastWarningSpy.mockClear();
    focusControlSpy.mockClear();
    scrollIntoViewSpy.mockClear();
    pauseCountdownSpy.mockClear();
    acquireModalCountdownHoldSpy.mockClear();
    releaseModalCountdownHoldSpy.mockClear();

    const onApprove = vi.fn();
    const onReturn = vi.fn();
    const onUpdateReason = vi.fn();
    const onUpdatePassword = vi.fn();
    const extraGuard = ref("请先勾选业主主合同风险确认");

    const { root, app } = mountDynamic(() =>
      h(JgInlineApprovalPanelClient, {
        showApprove: true,
        showReturn: true,
        showReject: true,
        requiresSelfReview: true,
        extraValidationError: extraGuard.value,
        onApprove,
        onReturn,
        "onUpdate:selfReviewReason": onUpdateReason,
        "onUpdate:confirmationPassword": onUpdatePassword
      })
    );

    // 1. Does NOT expand inline self-review fields or t-popconfirm; shows 1-line hint & explicit self-review button labels
    expect(walk(root).find((node) => node.props["data-testid"] === "self-review-fields")).toBeUndefined();
    expect(walk(root).filter((node) => node.tag === "t-popconfirm")).toHaveLength(0);
    expect(findSelfReviewDialog(root)).toBeUndefined();
    expect(
      textOf(walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-self-review-hint")!).trim()
    ).toBe("本单涉及本人自审，点击下方按钮后将核验登录密码");

    const approveBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "approve"
    )!;
    const returnBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "return"
    )!;
    const rejectBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "reject"
    )!;
    expect(textOf(approveBtn).trim()).toBe("自审并同意通过");
    expect(textOf(returnBtn).trim()).toBe("自审并退回申请人修改");
    expect(textOf(rejectBtn).trim()).toBe("自审并驳回");

    // 2. Pre-validation step ①: Return with empty comment stays inline, focuses comment, does NOT open dialog (even before extraGuard!)
    (returnBtn.props.onClick as () => void)();
    await nextTick();
    expect(findSelfReviewDialog(root)).toBeUndefined();
    expect(toastWarningSpy).toHaveBeenCalledWith("请填写退回原因");
    expect(focusControlSpy).toHaveBeenCalledWith("jg-inline-approval-comment", { preventScroll: true });

    // 3. Pre-validation step ②: Approve with extraValidationError stays inline, does NOT open dialog
    toastWarningSpy.mockClear();
    (approveBtn.props.onClick as () => void)();
    await nextTick();
    expect(findSelfReviewDialog(root)).toBeUndefined();
    expect(toastWarningSpy).toHaveBeenCalledWith("请先勾选业主主合同风险确认");

    // 4. Clear extraGuard -> click Approve opens JgSelfReviewConfirmDialog and pauses continuous approval countdown
    extraGuard.value = "";
    await nextTick();
    (approveBtn.props.onClick as () => void)();
    await nextTick();

    const dialog = findSelfReviewDialog(root)!;
    expect(dialog).toBeDefined();
    expect(dialog.props.attach).toBe("body");
    expect(Number(dialog.props.zIndex)).toBeLessThanOrEqual(2600);
    expect(dialog.props.destroyOnClose).toBe(true);
    expect(acquireModalCountdownHoldSpy).toHaveBeenCalledWith("正在办理自审确认");
    expect(
      textOf(walk(dialog).find((n) => n.props["data-testid"] === "self-review-compact-notice")!).trim()
    ).toBe(DEFAULT_SELF_REVIEW_MESSAGE);
    expect(
      textOf(walk(dialog).find((n) => n.props["data-testid"] === "self-review-action-summary")!).trim()
    ).toBe("本次操作：同意通过");

    // 5. Missing reason/password inside modal -> blocks emit, highlights fields in modal, focuses reason
    toastWarningSpy.mockClear();
    focusControlSpy.mockClear();
    const confirmBtn = walk(dialog).find(
      (node) => node.tag === "t-button" && node.props["data-testid"] === "self-review-dialog-confirm"
    )!;
    expect(textOf(confirmBtn).trim()).toBe("验证密码并同意通过");
    (confirmBtn.props.onClick as () => void)();
    await nextTick();
    expect(onApprove).not.toHaveBeenCalled();
    expect(toastWarningSpy).toHaveBeenCalledWith("请填写自审原因");
    const reasonTextarea = walk(dialog).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "self-review-reason"
    )!;
    const pwdInput = walk(dialog).find(
      (node) => node.tag === "t-input" && node.props["data-testid"] === "self-review-password"
    )!;
    expect(reasonTextarea.props.status).toBe("error");
    expect(pwdInput.props.status).toBe("error");
    expect(pwdInput.props.size).toBe("large");
    expect(pwdInput.props.clearable).toBe(false);
    expect(focusControlSpy).toHaveBeenCalledWith("self-review-reason", { preventScroll: true });

    // 6. Quick reason chip smart fill/replace (never concatenates) & desktop auto-focus to password
    focusControlSpy.mockClear();
    const chip0 = walk(dialog).find(
      (node) => node.tag === "t-button" && node.props["data-quick-reason"] === DEFAULT_SELF_REVIEW_QUICK_REASONS[0]
    )!;
    const chip1 = walk(dialog).find(
      (node) => node.tag === "t-button" && node.props["data-quick-reason"] === DEFAULT_SELF_REVIEW_QUICK_REASONS[1]
    )!;
    (chip0.props.onClick as () => void)();
    await nextTick();
    await nextTick();
    expect(onUpdateReason).toHaveBeenLastCalledWith(DEFAULT_SELF_REVIEW_QUICK_REASONS[0]);
    expect(chip0.props["aria-pressed"]).toBe(true);
    expect(focusControlSpy).toHaveBeenCalledWith("self-review-password", { preventScroll: true });

    // Clicking second chip replaces first chip instead of concatenating
    (chip1.props.onClick as () => void)();
    await nextTick();
    expect(onUpdateReason).toHaveBeenLastCalledWith(DEFAULT_SELF_REVIEW_QUICK_REASONS[1]);
    expect(chip1.props["aria-pressed"]).toBe(true);
    expect(chip0.props["aria-pressed"]).toBe(false);

    // 7. Fill password -> IME composing Enter is ignored; real Enter submits cleanly
    (pwdInput.props.onInputValue as (val: string) => void)("Secret#123");
    await nextTick();
    expect(onUpdatePassword).toHaveBeenLastCalledWith("Secret#123");

    (pwdInput.props.onTriggerEnter as (val: string, ctx?: { e?: Partial<KeyboardEvent> }) => void)(
      "Secret#123",
      { e: { isComposing: true } }
    );
    (pwdInput.props.onTriggerEnter as (val: string, ctx?: { e?: Partial<KeyboardEvent> }) => void)(
      "Secret#123",
      { e: { keyCode: 229 } }
    );
    (pwdInput.props.onTriggerEnter as (val: string, ctx?: { e?: Partial<KeyboardEvent> & { which?: number } }) => void)(
      "Secret#123",
      { e: { which: 229 } }
    );
    await nextTick();
    expect(onApprove).not.toHaveBeenCalled();

    (pwdInput.props.onTriggerEnter as (val: string, ctx?: { e?: Partial<KeyboardEvent> }) => void)(
      "Secret#123",
      { e: { isComposing: false, keyCode: 13 } }
    );
    await nextTick();
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledWith({
      comment: "",
      selfReviewReason: DEFAULT_SELF_REVIEW_QUICK_REASONS[1],
      confirmationPassword: "Secret#123"
    });

    app.unmount();
    expect(releaseModalCountdownHoldSpy).toHaveBeenCalledTimes(1);
  });

  it("preserves selfReviewReason on cancel while immediately clearing plaintext password (controlled single source of truth & passwordInputKey remount)", async () => {
    const controlledReason = ref("");
    const controlledPassword = ref("");
    const onApprove = vi.fn();

    const { root, app } = mountDynamic(() =>
      h(JgInlineApprovalPanelClient, {
        showApprove: true,
        requiresSelfReview: true,
        selfReviewReason: controlledReason.value,
        confirmationPassword: controlledPassword.value,
        "onUpdate:selfReviewReason": (val: string) => {
          controlledReason.value = val;
        },
        "onUpdate:confirmationPassword": (val: string) => {
          controlledPassword.value = val;
        },
        onApprove
      })
    );

    const approveBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "approve"
    )!;
    (approveBtn.props.onClick as () => void)();
    await nextTick();

    const firstDialog = findSelfReviewDialog(root)!;
    const firstReason = walk(firstDialog).find(
      (n) => n.tag === "t-textarea" && n.props["data-testid"] === "self-review-reason"
    )!;
    const firstPwd = walk(firstDialog).find(
      (n) => n.tag === "t-input" && n.props["data-testid"] === "self-review-password"
    )!;
    const firstMountId = firstPwd.props.mountId;

    (firstReason.props.onInputValue as (val: string) => void)("回头核对发票后继续审批");
    (firstPwd.props.onInputValue as (val: string) => void)("Plaintext!888");
    await nextTick();
    expect(controlledReason.value).toBe("回头核对发票后继续审批");
    expect(controlledPassword.value).toBe("Plaintext!888");

    // Click cancel -> dialog closes, reason is preserved, plaintext password is cleared immediately
    const cancelBtn = walk(firstDialog).find(
      (n) => n.tag === "t-button" && n.props["data-testid"] === "self-review-dialog-cancel"
    )!;
    (cancelBtn.props.onClick as () => void)();
    await nextTick();

    expect(findSelfReviewDialog(root)).toBeUndefined();
    expect(releaseModalCountdownHoldSpy).toHaveBeenCalled();
    expect(controlledReason.value).toBe("回头核对发票后继续审批");
    expect(controlledPassword.value).toBe("");

    // Reopen -> reason still filled, password is empty AND password input remounted (new mountId -> resets eye toggle)
    (approveBtn.props.onClick as () => void)();
    await nextTick();
    const reopenedDialog = findSelfReviewDialog(root)!;
    const reopenedReason = walk(reopenedDialog).find(
      (n) => n.tag === "t-textarea" && n.props["data-testid"] === "self-review-reason"
    )!;
    const reopenedPwd = walk(reopenedDialog).find(
      (n) => n.tag === "t-input" && n.props["data-testid"] === "self-review-password"
    )!;
    expect(reopenedReason.props.modelValue).toBe("回头核对发票后继续审批");
    expect(reopenedPwd.props.modelValue).toBe("");
    expect(reopenedPwd.props.mountId).not.toBe(firstMountId);

    // Close via ESC / overlay (update:visible false) -> also clears plaintext password immediately
    (reopenedPwd.props.onInputValue as (val: string) => void)("TempSecret#9");
    await nextTick();
    expect(controlledPassword.value).toBe("TempSecret#9");
    (reopenedDialog.props.onTriggerVisibleChange as (v: boolean) => void)(false);
    await nextTick();
    expect(findSelfReviewDialog(root)).toBeUndefined();
    expect(controlledPassword.value).toBe("");

    app.unmount();
  });

  it("locks dialog while busy (prevents close & double-submit), keeps dialog open & focuses password on server password error, ignores unrelated busy transitions, and closes cleanly on completeDecision(succeeded|stolen)", async () => {
    focusControlSpy.mockClear();
    const busy = ref(false);
    const serverError = ref("");
    const serverErrorCode = ref<string | null>(null);
    const onApprove = vi.fn();
    const onClearError = vi.fn();
    const panelRef = ref<{
      reset: () => void;
      openDecisionSheet: (intent?: "approve" | "return" | "reject") => void;
      completeDecision: (outcome?: "succeeded" | "stolen") => void;
    } | null>(null);

    const { root, app } = mountDynamic(() =>
      h(JgInlineApprovalPanelClient, {
        ref: panelRef,
        showApprove: true,
        requiresSelfReview: true,
        busy: busy.value,
        error: serverError.value,
        errorCode: serverErrorCode.value,
        onApprove,
        onClearError
      })
    );

    const approveBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "approve"
    )!;
    (approveBtn.props.onClick as () => void)();
    await nextTick();

    // Unrelated shared busy toggle (submittedInModal === false) MUST NOT close open dialog
    busy.value = true;
    await nextTick();
    busy.value = false;
    await nextTick();
    expect(findSelfReviewDialog(root)).toBeDefined();

    const dialog = findSelfReviewDialog(root)!;
    const reasonTextarea = walk(dialog).find(
      (n) => n.tag === "t-textarea" && n.props["data-testid"] === "self-review-reason"
    )!;
    const pwdInput = walk(dialog).find(
      (n) => n.tag === "t-input" && n.props["data-testid"] === "self-review-password"
    )!;
    const confirmBtn = walk(dialog).find(
      (n) => n.tag === "t-button" && n.props["data-testid"] === "self-review-dialog-confirm"
    )!;
    const cancelBtn = walk(dialog).find(
      (n) => n.tag === "t-button" && n.props["data-testid"] === "self-review-dialog-cancel"
    )!;

    (reasonTextarea.props.onInputValue as (val: string) => void)("本人复核金额无误");
    (pwdInput.props.onInputValue as (val: string) => void)("WrongPass");
    await nextTick();

    // Submit -> enter busy state
    (confirmBtn.props.onClick as () => void)();
    busy.value = true;
    await nextTick();

    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(dialog.props.closeBtn).toBe(false);
    expect(dialog.props.closeOnOverlayClick).toBe(false);
    expect(dialog.props.closeOnEscKeydown).toBe(false);
    expect(confirmBtn.props.disabled).toBe(true);
    expect(cancelBtn.props.disabled).toBe(true);

    // Attempts to close or double-submit while busy are completely blocked
    (dialog.props.onTriggerVisibleChange as (v: boolean) => void)(false);
    (confirmBtn.props.onClick as () => void)();
    (pwdInput.props.onTriggerEnter as (val: string, ctx?: { e?: Partial<KeyboardEvent> }) => void)(
      "WrongPass",
      { e: { keyCode: 13 } }
    );
    await nextTick();
    expect(findSelfReviewDialog(root)).toBeDefined();
    expect(onApprove).toHaveBeenCalledTimes(1);

    // Server returns password error -> dialog stays OPEN, password box turns red and auto-focuses
    focusControlSpy.mockClear();
    serverError.value = "当前登录密码不正确";
    serverErrorCode.value = "INVALID_CONFIRMATION_PASSWORD";
    busy.value = false;
    await nextTick();
    await nextTick();

    expect(findSelfReviewDialog(root)).toBeDefined();
    expect(pwdInput.props.status).toBe("error");
    expect(
      textOf(walk(dialog).find((n) => n.props["data-testid"] === "self-review-password-error")!).trim()
    ).toBe("当前登录密码不正确");
    expect(focusControlSpy).toHaveBeenCalledWith("self-review-password", { preventScroll: true });

    // Typing a new password emits clear-error and immediately hides stale server error even if parent doesn't clear prop
    (pwdInput.props.onInputValue as (val: string) => void)("CorrectPass#1");
    await nextTick();
    expect(onClearError).toHaveBeenCalled();
    expect(pwdInput.props.status).toBe("default");
    expect(walk(dialog).find((n) => n.props["data-testid"] === "self-review-password-error")).toBeUndefined();

    // Local validation trigger + clear must NOT flash back stale server error
    (pwdInput.props.onInputValue as (val: string) => void)("");
    await nextTick();
    (confirmBtn.props.onClick as () => void)();
    await nextTick();
    expect(
      textOf(walk(dialog).find((n) => n.props["data-testid"] === "self-review-password-error")!).trim()
    ).toBe("请输入当前密码");
    (pwdInput.props.onInputValue as (val: string) => void)("CorrectPass#2");
    await nextTick();
    expect(walk(dialog).find((n) => n.props["data-testid"] === "self-review-password-error")).toBeUndefined();

    // Explicit completeDecision("succeeded") closes modal & resets comment/reason/password
    panelRef.value?.completeDecision("succeeded");
    await nextTick();
    expect(findSelfReviewDialog(root)).toBeUndefined();

    // Reopen and verify explicit completeDecision("stolen") also closes modal & clears state
    serverError.value = "";
    serverErrorCode.value = null;
    await nextTick();
    const reopenedApproveBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "approve"
    )!;
    (reopenedApproveBtn.props.onClick as () => void)();
    await nextTick();
    const stolenDialog = findSelfReviewDialog(root)!;
    expect(
      walk(stolenDialog).find((n) => n.tag === "t-textarea" && n.props["data-testid"] === "self-review-reason")?.props.modelValue
    ).toBe("");
    expect(
      walk(stolenDialog).find((n) => n.tag === "t-input" && n.props["data-testid"] === "self-review-password")?.props.modelValue
    ).toBe("");
    panelRef.value?.completeDecision("stolen");
    await nextTick();
    expect(findSelfReviewDialog(root)).toBeUndefined();

    app.unmount();
  });

  it("closes modal and clears password via safe transitional fallback when submittedInModal completes busy true->false with zero errors", async () => {
    const busy = ref(false);
    const pwd = ref("");
    const onApprove = vi.fn();

    const { root, app } = mountDynamic(() =>
      h(JgInlineApprovalPanelClient, {
        showApprove: true,
        requiresSelfReview: true,
        busy: busy.value,
        confirmationPassword: pwd.value,
        "onUpdate:confirmationPassword": (val: string) => {
          pwd.value = val;
        },
        onApprove
      })
    );

    const approveBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "approve"
    )!;
    (approveBtn.props.onClick as () => void)();
    await nextTick();

    const dialog = findSelfReviewDialog(root)!;
    (walk(dialog).find((n) => n.props["data-testid"] === "self-review-reason")!.props.onInputValue as (v: string) => void)("复核无误");
    (walk(dialog).find((n) => n.props["data-testid"] === "self-review-password")!.props.onInputValue as (v: string) => void)("Valid#2026");
    await nextTick();

    (walk(dialog).find((n) => n.props["data-testid"] === "self-review-dialog-confirm")!.props.onClick as () => void)();
    busy.value = true;
    await nextTick();
    busy.value = false;
    await nextTick();

    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(findSelfReviewDialog(root)).toBeUndefined();
    expect(pwd.value).toBe("");

    app.unmount();
  });

  it("displays external server error, enforces extraValidationError guard, and respects disabled/busy states", async () => {
    const onApprove = vi.fn();
    const extraGuard = ref("请先勾选业主主合同风险确认");
    const serverError = ref("当前节点已被其他审批人办理");

    const { root, app } = mountDynamic(() =>
      h(JgInlineApprovalPanelClient, {
        error: serverError.value,
        extraValidationError: extraGuard.value,
        showApprove: true,
        showReturn: true,
        returnDisabled: true,
        returnDisabledReason: "当前节点不支持退回申请人",
        onApprove
      })
    );

    // Server error renders immediately
    expect(
      walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-error")?.props.message
    ).toBe("当前节点已被其他审批人办理");

    // Disabled return button shows tooltip with disabledReason
    const tooltip = walk(root).find((node) => node.tag === "t-tooltip");
    expect(tooltip?.props.content).toBe("当前节点不支持退回申请人");

    // extraValidationError blocks approve popconfirm before opening AND blocks direct confirm
    const approvePopconfirm = walk(root).find(
      (node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "approve"
    );
    toastWarningSpy.mockClear();
    (approvePopconfirm!.props.onTriggerVisibleChange as (v: boolean) => void)(true);
    await nextTick();
    expect(approvePopconfirm?.props.visible).toBe(false);
    expect(toastWarningSpy).toHaveBeenCalledWith("请先勾选业主主合同风险确认");

    (approvePopconfirm!.props.onTriggerConfirm as () => void)();
    await nextTick();
    expect(onApprove).not.toHaveBeenCalled();
    expect(
      walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-error")?.props.message
    ).toBe("请先勾选业主主合同风险确认");
    expect(
      textOf(
        walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-actions-error")!
      ).trim()
    ).toBe("请先勾选业主主合同风险确认");

    // Clear extra guard -> approve popconfirm opens and confirms cleanly
    extraGuard.value = "";
    serverError.value = "";
    await nextTick();
    (approvePopconfirm!.props.onTriggerVisibleChange as (v: boolean) => void)(true);
    await nextTick();
    expect(approvePopconfirm?.props.visible).toBe(true);
    (approvePopconfirm!.props.onTriggerConfirm as () => void)();
    await nextTick();
    expect(approvePopconfirm?.props.visible).toBe(false);
    expect(onApprove).toHaveBeenCalledTimes(1);
    app.unmount();

    // Busy & approveDisabled omit popconfirm wrapper so disabled button cannot open popover
    const busyMount = mountPanel({
      busy: true,
      showApprove: true,
      showReject: true,
      rejectRequireConfirm: true
    });
    expect(walk(busyMount.root).filter((node) => node.tag === "t-popconfirm")).toHaveLength(0);
    const busyTextarea = walk(busyMount.root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
    );
    expect(busyTextarea?.props.disabled).toBe(true);
    busyMount.app.unmount();

    const disabledApproveMount = mountPanel({
      showApprove: true,
      approveDisabled: true,
      approveDisabledReason: "存在未解决风险项"
    });
    expect(walk(disabledApproveMount.root).filter((node) => node.tag === "t-popconfirm")).toHaveLength(0);
    const approveTooltip = walk(disabledApproveMount.root).find((node) => node.tag === "t-tooltip");
    expect(approveTooltip?.props.content).toBe("存在未解决风险项");
    disabledApproveMount.app.unmount();
  });

  it("supports two-choice returnTarget (applicant vs previous node) when canReturnToPrevious is true", async () => {
    const onReject = vi.fn();
    const { root, app } = mountPanel({
      showApprove: true,
      showReject: true,
      canReturnToPrevious: true,
      rejectRequireConfirm: true,
      onReject
    });

    const selector = walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-return-target");
    expect(selector).toBeDefined();
    expect(textOf(root)).toContain("退回原发起人修改重提");
    expect(textOf(root)).toContain("退回上一审批节点重审");

    const commentBox = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
    );
    (commentBox!.props.onInputValue as (val: string) => void)("请上一节点重新复核数量");
    await nextTick();

    const radioGroup = walk(root).find((node) => node.tag === "t-radio-group");
    expect(radioGroup?.props.modelValue).toBe("applicant");
    (radioGroup!.props.onSelectValue as (val: string) => void)("previous");
    await nextTick();

    const rejectPopconfirm = walk(root).find(
      (node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "reject"
    );
    expect(String(rejectPopconfirm?.props.confirmBtn)).toBe("确认退回上一节点");
    expect(String(rejectPopconfirm?.props.content)).toContain("单据内容保持锁定");
    expect(String(rejectPopconfirm?.props.content)).not.toContain("单据金额保持锁定");
    (rejectPopconfirm!.props.onTriggerConfirm as () => void)();
    await nextTick();

    expect(onReject).toHaveBeenCalledWith({
      comment: "请上一节点重新复核数量",
      selfReviewReason: "",
      confirmationPassword: "",
      returnTarget: "previous"
    });
    app.unmount();
  });

  it("preserves inputs & open modal on same-record query/hash changes, and clears all sensitive fields + password on business path change, resetKey, reset(), sameRecordNextStepSignal, and requiresSelfReview true->false", async () => {
    const fakeRoute = Vue.reactive({
      path: "/项目资金计划/plan-1",
      fullPath: "/项目资金计划/plan-1?approvalQueue=1"
    });
    const resetKey = ref("step-0");
    const requiresSelfReview = ref(true);
    const controlledPassword = ref("");
    const panelRef = ref<{ reset: () => void } | null>(null);
    const onApprove = vi.fn();

    const { root, app } = mountDynamic(
      () =>
        h(JgInlineApprovalPanelClient, {
          ref: panelRef,
          resetKey: resetKey.value,
          showApprove: true,
          showReject: true,
          canReturnToPrevious: true,
          rejectRequireConfirm: true,
          requiresSelfReview: requiresSelfReview.value,
          confirmationPassword: controlledPassword.value,
          "onUpdate:confirmationPassword": (val: string) => {
            controlledPassword.value = val;
          },
          onApprove
        }),
      fakeRoute
    );

    const openAndFillSensitiveFields = async () => {
      const commentBox = walk(root).find(
        (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
      )!;
      (commentBox.props.onInputValue as (val: string) => void)("同意本笔款项");
      const radioGroup = walk(root).find((node) => node.tag === "t-radio-group")!;
      (radioGroup.props.onSelectValue as (val: string) => void)("previous");
      await nextTick();

      const approveBtn = walk(root).find(
        (node) => node.tag === "t-button" && node.props["data-action"] === "approve"
      )!;
      (approveBtn.props.onClick as () => void)();
      await nextTick();

      const dialog = findSelfReviewDialog(root)!;
      const reasonBox = walk(dialog).find(
        (node) => node.tag === "t-textarea" && node.props["data-testid"] === "self-review-reason"
      )!;
      (reasonBox.props.onInputValue as (val: string) => void)("紧急代办");
      const pwdBox = walk(dialog).find(
        (node) => node.tag === "t-input" && node.props["data-testid"] === "self-review-password"
      )!;
      (pwdBox.props.onInputValue as (val: string) => void)("PlaintextSecret!99");
      await nextTick();
    };

    const expectAllCleared = () => {
      expect(findSelfReviewDialog(root)).toBeUndefined();
      expect(controlledPassword.value).toBe("");
      expect(
        walk(root).find((node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment")?.props.modelValue
      ).toBe("");
      expect(walk(root).find((node) => node.tag === "t-radio-group")?.props.modelValue).toBe("applicant");
      expect(walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-error")).toBeUndefined();
    };

    // 0. Same-record query/hash change MUST NOT wipe inputs or kill open modal
    await openAndFillSensitiveFields();
    fakeRoute.fullPath = "/项目资金计划/plan-1?tab=attachments#progress";
    await nextTick();
    expect(findSelfReviewDialog(root)).toBeDefined();
    expect(controlledPassword.value).toBe("PlaintextSecret!99");
    expect(
      walk(root).find((node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment")?.props.modelValue
    ).toBe("同意本笔款项");

    // 1. Business path change resets all fields including plaintext password and closes modal
    fakeRoute.path = "/项目资金计划/plan-2";
    fakeRoute.fullPath = "/项目资金计划/plan-2?approvalQueue=1";
    await nextTick();
    expectAllCleared();

    // 2. resetKey change (e.g. dual-role next step on same record) resets all fields
    await openAndFillSensitiveFields();
    resetKey.value = "step-1";
    await nextTick();
    expectAllCleared();

    // 3. Exposed reset() method resets all fields
    await openAndFillSensitiveFields();
    panelRef.value?.reset();
    await nextTick();
    expectAllCleared();

    // 4. Continuous approval sameRecordNextStepSignal resets all sensitive fields
    await openAndFillSensitiveFields();
    continuousApprovalSignalState.sameRecordNextStepSignal += 1;
    await nextTick();
    expectAllCleared();

    // 5. requiresSelfReview true -> false (e.g. switching parallel duty) immediately closes dialog & clears password
    await openAndFillSensitiveFields();
    requiresSelfReview.value = false;
    await nextTick();
    expect(findSelfReviewDialog(root)).toBeUndefined();
    expect(controlledPassword.value).toBe("");

    app.unmount();
  });

  it("keeps reject button label distinct from return button and isolates returnTarget on final reject in both non-self-review and self-review modes", async () => {
    // 1. Non-self-review
    const onReject = vi.fn();
    const onReturn = vi.fn();
    const normal = mountPanel({
      title: "付款审批",
      showApprove: true,
      showReturn: true,
      showReject: true,
      rejectLabel: "驳回终止",
      canReturnToPrevious: true,
      rejectRequireConfirm: false,
      comment: "不符合同约定，直接驳回",
      onReject,
      onReturn
    });

    const radioGroup = walk(normal.root).find((node) => node.tag === "t-radio-group")!;
    (radioGroup.props.onSelectValue as (val: string) => void)("previous");
    await nextTick();

    const returnBtn = walk(normal.root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "return"
    )!;
    const rejectBtn = walk(normal.root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "reject"
    )!;
    expect(textOf(returnBtn).trim()).toBe("退回上一审批节点重审");
    expect(textOf(rejectBtn).trim()).toBe("驳回终止");

    (rejectBtn.props.onClick as () => void)();
    await nextTick();
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onReject.mock.calls[0][0]).not.toHaveProperty("returnTarget");

    (returnBtn.props.onClick as () => void)();
    await nextTick();
    expect(onReturn).toHaveBeenCalledWith({
      comment: "不符合同约定，直接驳回",
      selfReviewReason: "",
      confirmationPassword: "",
      returnTarget: "previous"
    });
    normal.app.unmount();

    // 2. Self-review mode: final reject MUST NOT include returnTarget; return MUST include returnTarget: "previous"
    const onSelfReject = vi.fn();
    const onSelfReturn = vi.fn();
    const selfMode = mountPanel({
      title: "付款审批",
      showApprove: true,
      showReturn: true,
      showReject: true,
      rejectLabel: "驳回终止",
      canReturnToPrevious: true,
      requiresSelfReview: true,
      comment: "价格明显异常",
      onReject: onSelfReject,
      onReturn: onSelfReturn
    });

    (walk(selfMode.root).find((node) => node.tag === "t-radio-group")!.props.onSelectValue as (v: string) => void)("previous");
    await nextTick();

    // Reject path
    (walk(selfMode.root).find((n) => n.tag === "t-button" && n.props["data-action"] === "reject")!.props.onClick as () => void)();
    await nextTick();
    const rejectDialog = findSelfReviewDialog(selfMode.root)!;
    expect(
      textOf(walk(rejectDialog).find((n) => n.props["data-testid"] === "self-review-action-summary")!).trim()
    ).toBe("本次操作：驳回终止｜原因：价格明显异常");
    expect(
      textOf(walk(rejectDialog).find((n) => n.props["data-testid"] === "self-review-dialog-confirm")!).trim()
    ).toBe("验证密码并驳回");
    (walk(rejectDialog).find((n) => n.props["data-testid"] === "self-review-reason")!.props.onInputValue as (v: string) => void)("自审驳回留痕");
    (walk(rejectDialog).find((n) => n.props["data-testid"] === "self-review-password")!.props.onInputValue as (v: string) => void)("Pass#123");
    await nextTick();
    (walk(rejectDialog).find((n) => n.props["data-testid"] === "self-review-dialog-confirm")!.props.onClick as () => void)();
    await nextTick();
    expect(onSelfReject).toHaveBeenCalledTimes(1);
    expect(onSelfReject).toHaveBeenCalledWith({
      comment: "价格明显异常",
      selfReviewReason: "自审驳回留痕",
      confirmationPassword: "Pass#123"
    });
    expect(onSelfReject.mock.calls[0][0]).not.toHaveProperty("returnTarget");

    // Close and test Return path with previous target
    (walk(rejectDialog).find((n) => n.props["data-testid"] === "self-review-dialog-cancel")!.props.onClick as () => void)();
    await nextTick();
    (walk(selfMode.root).find((n) => n.tag === "t-button" && n.props["data-action"] === "return")!.props.onClick as () => void)();
    await nextTick();
    const returnDialog = findSelfReviewDialog(selfMode.root)!;
    expect(
      textOf(walk(returnDialog).find((n) => n.props["data-testid"] === "self-review-action-summary")!).trim()
    ).toBe("本次操作：退回上一审批节点重审｜原因：价格明显异常");
    expect(
      textOf(walk(returnDialog).find((n) => n.props["data-testid"] === "self-review-dialog-confirm")!).trim()
    ).toBe("验证密码并退回上一节点");
    (walk(returnDialog).find((n) => n.props["data-testid"] === "self-review-password")!.props.onInputValue as (v: string) => void)("Pass#123");
    await nextTick();
    (walk(returnDialog).find((n) => n.props["data-testid"] === "self-review-dialog-confirm")!.props.onClick as () => void)();
    await nextTick();
    expect(onSelfReturn).toHaveBeenCalledWith({
      comment: "价格明显异常",
      selfReviewReason: "自审驳回留痕",
      confirmationPassword: "Pass#123",
      returnTarget: "previous"
    });

    selfMode.app.unmount();
  });

  it("opens embedded JgApprovalDecisionSheet via openDecisionSheet(), clears reject popconfirm, renders custom selfReviewMessage in-place (max 1 layer), and reuses inline validation & events", async () => {
    const panelRef = ref<{
      reset: () => void;
      openDecisionSheet: (intent?: "approve" | "return" | "reject") => void;
    } | null>(null);
    const onApprove = vi.fn();
    const onReturn = vi.fn();
    const onReject = vi.fn();
    const proxyMessage =
      "本单由经办人代您提交，但报销人为您本人且已进入您的审批节点。按内控规定，请说明自审原因并输入当前登录密码。";

    const { root, app } = mountDynamic(() =>
      h(JgInlineApprovalPanelClient, {
        ref: panelRef,
        title: "付款审批",
        nodeLabel: "董事长审批",
        showApprove: true,
        showReturn: true,
        showReject: true,
        requiresSelfReview: false,
        selfReviewMessage: proxyMessage,
        decisionSummary: {
          title: "钢材采购合同 · 5月进度款",
          payerName: "云南建工总公司",
          payerLabel: "付款方 / 付款单位",
          payeeName: "云南钢材供应链有限公司",
          payeeBankAccount: "6222 0210 0112 3456 789",
          amountText: "¥256,000.00",
          amountCents: "25600000"
        },
        onApprove,
        onReturn,
        onReject
      })
    );

    const inlineReturnBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "return"
    );
    expect(inlineReturnBtn?.props.theme).toBe("default");
    expect(walk(root).find((node) => node.props["data-testid"] === "jg-approval-decision-sheet")).toBeUndefined();

    // Open reject popconfirm first, then call openDecisionSheet() -> rejectConfirmVisible MUST be cleared!
    const commentBox = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
    )!;
    (commentBox.props.onInputValue as (val: string) => void)("暂存意见");
    await nextTick();
    const rejectPopconfirm = walk(root).find(
      (node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "reject"
    )!;
    (rejectPopconfirm.props.onTriggerVisibleChange as (v: boolean) => void)(true);
    await nextTick();
    expect(rejectPopconfirm.props.visible).toBe(true);

    (commentBox.props.onInputValue as (val: string) => void)("");
    await nextTick();
    panelRef.value?.openDecisionSheet("return");
    await nextTick();
    expect(rejectPopconfirm.props.visible).toBe(false);

    const sheetDialog = walk(root).find(
      (node) => node.tag === "t-dialog" && walk(node).some((n) => n.props["data-testid"] === "jg-approval-decision-sheet")
    )!;
    expect(sheetDialog).toBeDefined();
    const sheet = walk(sheetDialog).find(
      (node) => node.props["data-testid"] === "jg-approval-decision-sheet"
    )!;
    expect(sheet.props["data-intent"]).toBe("return");
    expect(textOf(sheet)).toContain("付款方 / 付款单位");
    expect(textOf(sheet)).toContain("云南建工总公司");
    expect(textOf(sheet)).toContain("云南钢材供应链有限公司");
    expect(textOf(sheet)).toContain("银行尾号 6789");
    expect(textOf(sheet)).toContain("人民币大写：贰拾伍万陆仟元整");

    // Empty comment blocks sheet return (actions live inside #footer of sheetDialog)
    const sheetReturnBtn = walk(sheetDialog).find(
      (node) => node.tag === "t-button" && node.props["data-sheet-action"] === "return"
    )!;
    (sheetReturnBtn.props.onClick as () => void)();
    await nextTick();
    expect(onReturn).not.toHaveBeenCalled();
    expect(
      walk(sheet).find((node) => node.props["data-testid"] === "decision-sheet-error")?.props.message
    ).toBe("请填写退回原因");

    // Tap quick comment chip "请补发票" -> return emits with comment
    const chip = walk(sheet).find(
      (node) => node.tag === "t-button" && node.props["data-quick-comment"] === "请补发票"
    )!;
    (chip.props.onClick as () => void)();
    await nextTick();
    (sheetReturnBtn.props.onClick as () => void)();
    await nextTick();
    expect(onReturn).toHaveBeenCalledWith({
      comment: "请补发票",
      selfReviewReason: "",
      confirmationPassword: ""
    });

    // Sheet approve emits approve with current comment
    const sheetApproveBtn = walk(sheetDialog).find(
      (node) => node.tag === "t-button" && node.props["data-sheet-action"] === "approve"
    )!;
    (sheetApproveBtn.props.onClick as () => void)();
    await nextTick();
    expect(onApprove).toHaveBeenCalledWith({
      comment: "请补发票",
      selfReviewReason: "",
      confirmationPassword: ""
    });

    // reset() closes decision sheet
    panelRef.value?.reset();
    await nextTick();
    expect(walk(root).find((node) => node.props["data-testid"] === "jg-approval-decision-sheet")).toBeUndefined();

    app.unmount();

    // When requiresSelfReview is true and DecisionSheet is open, self-review renders in-place inside sheet (never opens second self-review modal)
    const selfSheetRef = ref<{ openDecisionSheet: (intent?: "approve" | "return" | "reject") => void } | null>(null);
    const selfSheetMount = mountDynamic(() =>
      h(JgInlineApprovalPanelClient, {
        ref: selfSheetRef,
        showApprove: true,
        requiresSelfReview: true,
        selfReviewMessage: proxyMessage
      })
    );
    selfSheetRef.value?.openDecisionSheet("approve");
    await nextTick();
    expect(findSelfReviewDialog(selfSheetMount.root)).toBeUndefined();
    const selfSheet = walk(selfSheetMount.root).find(
      (node) => node.props["data-testid"] === "jg-approval-decision-sheet"
    )!;
    expect(textOf(selfSheet)).toContain(proxyMessage);
    selfSheetMount.app.unmount();
  });

  it("enforces two-step confirmation when rejecting from mobile JgApprovalDecisionSheet if rejectRequireConfirm is true", async () => {
    const panelRef = ref<{
      reset: () => void;
      openDecisionSheet: (intent?: "approve" | "return" | "reject") => void;
    } | null>(null);
    const onReject = vi.fn();

    const { root, app } = mountDynamic(() =>
      h(JgInlineApprovalPanelClient, {
        ref: panelRef,
        title: "付款审批",
        nodeLabel: "张总",
        showApprove: true,
        showReturn: true,
        showReject: true,
        rejectConfirmText: "驳回后本轮审批将终止，确认否决？",
        rejectConfirmBtn: "确认否决作废",
        decisionSummary: {
          title: "钢材采购合同 · 5月进度款",
          nodeName: "董事长审批",
          payeeName: "云南钢材供应链有限公司",
          amountCents: "25600000"
        },
        onReject
      })
    );

    panelRef.value?.openDecisionSheet("reject");
    await nextTick();

    const sheet = walk(root).find(
      (node) => node.props["data-testid"] === "jg-approval-decision-sheet"
    )!;
    const sheetRejectBtn = walk(sheet).find(
      (node) => node.tag === "t-button" && node.props["data-sheet-action"] === "reject"
    )!;

    // 1. Empty comment -> blocked with error and confirmation dialog does NOT open
    (sheetRejectBtn.props.onClick as () => void)();
    await nextTick();
    expect(onReject).not.toHaveBeenCalled();
    expect(
      walk(root).find((node) => node.props["data-testid"] === "decision-sheet-reject-confirm-dialog")
    ).toBeUndefined();
    expect(
      walk(sheet).find((node) => node.props["data-testid"] === "decision-sheet-error")?.props.message
    ).toBe("请填写驳回原因");

    // 2. Fill comment -> click reject -> opens secondary confirm dialog WITHOUT emitting reject yet
    const sheetTextarea = walk(sheet).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "decision-sheet-comment"
    )!;
    (sheetTextarea.props.onInputValue as (val: string) => void)("金额与结算单不一致，否决作废");
    await nextTick();

    (sheetRejectBtn.props.onClick as () => void)();
    await nextTick();
    expect(onReject).not.toHaveBeenCalled();

    const confirmDialog = walk(root).find(
      (node) => node.props["data-testid"] === "decision-sheet-reject-confirm-dialog"
    );
    expect(confirmDialog).toBeDefined();
    expect(textOf(confirmDialog!)).toContain("驳回后本轮审批将终止，确认否决？");

    // 3. Clicking cancel closes confirm dialog without submitting
    const cancelBtn = walk(confirmDialog!).find(
      (node) => node.props["data-testid"] === "decision-sheet-reject-confirm-cancel"
    )!;
    (cancelBtn.props.onClick as () => void)();
    await nextTick();
    expect(onReject).not.toHaveBeenCalled();
    expect(
      walk(root).find((node) => node.props["data-testid"] === "decision-sheet-reject-confirm-dialog")
    ).toBeUndefined();

    // 4. Re-click reject -> click confirm -> submits reject exactly once with validated payload
    (sheetRejectBtn.props.onClick as () => void)();
    await nextTick();
    const reopenedDialog = walk(root).find(
      (node) => node.props["data-testid"] === "decision-sheet-reject-confirm-dialog"
    )!;
    const submitBtn = walk(reopenedDialog).find(
      (node) => node.props["data-testid"] === "decision-sheet-reject-confirm-submit"
    )!;
    (submitBtn.props.onClick as () => void)();
    await nextTick();

    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onReject).toHaveBeenCalledWith({
      comment: "金额与结算单不一致，否决作废",
      selfReviewReason: "",
      confirmationPassword: ""
    });

    app.unmount();
  });

  it("passes custom approveLabel, returnLabel, and rejectLabel through to embedded mobile JgApprovalDecisionSheet", async () => {
    const panelRef = ref<{
      openDecisionSheet: (intent?: "approve" | "return" | "reject") => void;
    } | null>(null);

    const { root, app } = mountDynamic(() =>
      h(JgInlineApprovalPanelClient, {
        ref: panelRef,
        title: "合同审批",
        showApprove: true,
        approveLabel: "同意并签署合同",
        showReturn: true,
        returnLabel: "退回重拟条款",
        showReject: true,
        rejectLabel: "驳回终止签约"
      })
    );

    panelRef.value?.openDecisionSheet("approve");
    await nextTick();

    const sheet = walk(root).find(
      (node) => node.props["data-testid"] === "jg-approval-decision-sheet"
    )!;
    const sheetApproveBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-sheet-action"] === "approve"
    )!;
    const sheetReturnBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-sheet-action"] === "return"
    )!;
    const sheetRejectBtn = walk(sheet).find(
      (node) => node.tag === "t-button" && node.props["data-sheet-action"] === "reject"
    )!;

    expect(textOf(sheetApproveBtn).trim()).toBe("同意并签署合同");
    expect(textOf(sheetReturnBtn).trim()).toBe("退回重拟条款");
    expect(textOf(sheetRejectBtn).trim()).toBe("驳回终止签约");

    app.unmount();
  });

  it("enforces clean host architecture, modal UI governance, --jg-* tokens, and mobile <= 767px full-width 44px touch targets", () => {
    const panelSource = readFileSync(new URL("./JgInlineApprovalPanel.vue", import.meta.url), "utf8");
    expect(panelSource).not.toMatch(/<t-dialog\b/i);
    expect(panelSource).not.toMatch(/<t-drawer\b/i);
    expect(panelSource).not.toMatch(/theme="warning"/i);
    expect(panelSource).toContain("<t-popconfirm");
    expect(panelSource).toContain("<JgSelfReviewConfirmDialog");
    expect(panelSource).toContain("<JgApprovalDecisionSheet");
    expect(panelSource).toContain("var(--jg-color-brand)");
    expect(panelSource).toContain("var(--jg-color-bg-surface)");
    expect(panelSource).toContain("var(--jg-color-border)");
    expect(panelSource).toContain("@media (max-width: 767px)");
    expect(panelSource).toContain("min-height: 44px");
    expect(panelSource).toContain("width: 100%");
    expect(panelSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    const dialogSource = readFileSync(new URL("./JgSelfReviewConfirmDialog.vue", import.meta.url), "utf8");
    expect(dialogSource).toContain('attach="body"');
    expect(dialogSource).toContain(':z-index="2555"');
    expect(dialogSource).toContain(':destroy-on-close="true"');
    expect(dialogSource).not.toContain(".t-dialog--full-screen");
    expect(dialogSource).not.toMatch(/<t-drawer\b/i);
    expect(dialogSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(dialogSource).toContain('html[data-keyboard="open"]');
    expect(dialogSource).toContain("minmax(0, 1fr) minmax(0, 2fr)");
  });
});
