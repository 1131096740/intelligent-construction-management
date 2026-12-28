import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import * as vueRouter from "vue-router";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as useUnsavedChangesGuardModule from "../lib/use-unsaved-changes-guard";
import * as rmbUppercaseModule from "../lib/rmb-uppercase";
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

const continuousApprovalSignalState = Vue.reactive({ sameRecordNextStepSignal: 0 });
const toastWarningSpy = vi.fn();
const ApprovalSelfReviewFieldsClient = compileSfc("./ApprovalSelfReviewFields.vue");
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
const JgApprovalDecisionSheetClient = compileSfc("./JgApprovalDecisionSheet.vue", (name: string) => {
  if (name === "../lib/rmb-uppercase") {
    return rmbUppercaseModule;
  }
  if (name === "./ApprovalSelfReviewFields.vue") {
    return { __esModule: true, default: ApprovalSelfReviewFieldsClient };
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
    return { __esModule: true, default: ApprovalSelfReviewFieldsClient };
  }
  if (name === "./JgActionButton.vue") {
    return { __esModule: true, default: JgActionButtonClient };
  }
  if (name === "./JgStatusTag.vue") {
    return { __esModule: true, default: JgStatusTagClient };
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

const TInputStub = defineComponent({
  name: "TInput",
  inheritAttrs: false,
  props: {
    modelValue: { type: String, default: "" },
    type: { type: String, default: "text" },
    placeholder: { type: String, default: "" },
    disabled: { type: Boolean, default: false },
    status: { type: String, default: "default" }
  },
  emits: ["update:modelValue"],
  setup(props, { attrs, emit, expose }) {
    expose({
      focus: (options?: FocusOptions) => focusControlSpy(attrs["data-testid"] ?? "t-input", options)
    });
    return () =>
      h("t-input", {
        ...attrs,
        modelValue: props.modelValue,
        type: props.type,
        placeholder: props.placeholder,
        disabled: props.disabled,
        status: props.status,
        onInputValue: (val: string) => emit("update:modelValue", val)
      });
  }
});

const TButtonStub = defineComponent({
  name: "TButton",
  inheritAttrs: false,
  props: {
    theme: { type: String, default: "default" },
    variant: { type: String, default: "base" },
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
    footer: { type: [Boolean, Object], default: false }
  },
  emits: ["update:visible", "close"],
  setup(props, { attrs, slots }) {
    return () =>
      props.visible
        ? h("t-dialog", { ...attrs, visible: props.visible, attach: props.attach, footer: props.footer }, [
            slots.header?.(),
            slots.default?.()
          ])
        : null;
  }
});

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
  app.mount(root);
  return { root, app };
}

describe("JgInlineApprovalPanel", () => {
  it("renders title, node badge, next-step hint, slots, and wraps approve button in t-popconfirm", () => {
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

    // Self-review fields are omitted when requiresSelfReview is false
    expect(walk(root).find((node) => node.props.class === "approval-self-review-fields")).toBeUndefined();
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
    const controlledRoot = makeNode("root");
    const controlledApp = renderer.createApp(
      defineComponent({
        render: () =>
          h(JgInlineApprovalPanelClient, {
            comment: boundComment.value,
            "onUpdate:comment": (val: string) => {
              boundComment.value = val;
            },
            onApprove: onControlledApprove
          })
      })
    );
    controlledApp.component("TTag", TTagStub);
    controlledApp.component("TAlert", TAlertStub);
    controlledApp.component("TTextarea", TTextareaStub);
    controlledApp.component("TInput", TInputStub);
    controlledApp.component("TButton", TButtonStub);
    controlledApp.component("TPopconfirm", TPopconfirmStub);
    controlledApp.component("TTooltip", TTooltipStub);
    controlledApp.component("TRadioGroup", TRadioGroupStub);
    controlledApp.component("TRadio", TRadioStub);
    controlledApp.component("TDialog", TDialogStub);
    controlledApp.mount(controlledRoot);

    const controlledTextarea = walk(controlledRoot).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
    );
    expect(controlledTextarea?.props.modelValue).toBe("初始意见");
    (controlledTextarea!.props.onInputValue as (val: string) => void)("已复核清单");
    await nextTick();
    expect(boundComment.value).toBe("已复核清单");

    const controlledConfirm = walk(controlledRoot).find(
      (node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "approve"
    );
    (controlledConfirm!.props.onTriggerConfirm as () => void)();
    expect(onControlledApprove).toHaveBeenCalledWith({
      comment: "已复核清单",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    controlledApp.unmount();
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

  it("validates reject reason inline in both direct mode and rejectRequireConfirm popconfirm mode", async () => {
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

  it("enforces inline ApprovalSelfReviewFields validation when requiresSelfReview is true", async () => {
    const onApprove = vi.fn();
    const onReturn = vi.fn();
    const onUpdateReason = vi.fn();
    const onUpdatePassword = vi.fn();

    const { root, app } = mountPanel({
      showApprove: true,
      showReturn: true,
      requiresSelfReview: true,
      onApprove,
      onReturn,
      "onUpdate:selfReviewReason": onUpdateReason,
      "onUpdate:confirmationPassword": onUpdatePassword
    });

    // Renders ApprovalSelfReviewFields inline
    expect(walk(root).find((node) => node.props.class === "approval-self-review-fields")).toBeDefined();

    const approvePopconfirm = walk(root).find(
      (node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "approve"
    );

    // 1. Missing selfReviewReason -> blocked
    (approvePopconfirm!.props.onTriggerConfirm as () => void)();
    await nextTick();
    expect(onApprove).not.toHaveBeenCalled();
    expect(
      walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-error")?.props.message
    ).toBe("请填写自审原因");

    // 2. Fill selfReviewReason but missing password -> blocked
    const selfReviewTextarea = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props.placeholder === "请填写独立的自审原因"
    );
    expect(selfReviewTextarea).toBeDefined();
    (selfReviewTextarea!.props.onInputValue as (val: string) => void)("  主管直接经办紧急审批  ");
    await nextTick();
    expect(onUpdateReason).toHaveBeenCalledWith("  主管直接经办紧急审批  ");

    (approvePopconfirm!.props.onTriggerConfirm as () => void)();
    await nextTick();
    expect(onApprove).not.toHaveBeenCalled();
    expect(
      walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-error")?.props.message
    ).toBe("请输入当前密码");

    // 3. Fill password -> approve emits full payload
    const passwordInput = walk(root).find(
      (node) => node.tag === "t-input" && node.props.type === "password"
    );
    expect(passwordInput).toBeDefined();
    (passwordInput!.props.onInputValue as (val: string) => void)("Secret#123");
    await nextTick();
    expect(onUpdatePassword).toHaveBeenCalledWith("Secret#123");

    (approvePopconfirm!.props.onTriggerConfirm as () => void)();
    await nextTick();
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledWith({
      comment: "",
      selfReviewReason: "主管直接经办紧急审批",
      confirmationPassword: "Secret#123"
    });

    // Return with comment also receives self-review payload
    const commentBox = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
    );
    (commentBox!.props.onInputValue as (val: string) => void)("自审退回修正");
    await nextTick();
    const returnBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "return"
    );
    (returnBtn!.props.onClick as () => void)();
    await nextTick();
    expect(onReturn).toHaveBeenCalledWith({
      comment: "自审退回修正",
      selfReviewReason: "主管直接经办紧急审批",
      confirmationPassword: "Secret#123"
    });
    app.unmount();
  });

  it("displays external server error, enforces extraValidationError guard, and respects disabled/busy states", async () => {
    const onApprove = vi.fn();
    const extraGuard = ref("请先勾选业主主合同风险确认");
    const serverError = ref("当前节点已被其他审批人办理");

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(JgInlineApprovalPanelClient, {
            error: serverError.value,
            extraValidationError: extraGuard.value,
            showApprove: true,
            showReturn: true,
            returnDisabled: true,
            returnDisabledReason: "当前节点不支持退回申请人",
            onApprove
          })
      })
    );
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
    app.mount(root);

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

  it("clears comment, self-review reason, plaintext password, validation error, reject popover, and resets returnTarget on route.fullPath change, resetKey change, and reset()", async () => {
    const fakeRoute = Vue.reactive({ fullPath: "/项目资金计划/plan-1?approvalQueue=1" });
    const resetKey = ref("step-0");
    const panelRef = ref<{ reset: () => void } | null>(null);
    const onApprove = vi.fn();

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(JgInlineApprovalPanelClient, {
            ref: panelRef,
            resetKey: resetKey.value,
            showApprove: true,
            showReject: true,
            canReturnToPrevious: true,
            rejectRequireConfirm: true,
            requiresSelfReview: true,
            onApprove
          })
      })
    );
    app.provide(vueRouter.routeLocationKey, fakeRoute as unknown as vueRouter.RouteLocationNormalizedLoaded);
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
    app.mount(root);

    const fillSensitiveFields = async () => {
      const commentBox = walk(root).find(
        (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
      )!;
      (commentBox.props.onInputValue as (val: string) => void)("同意本笔款项");
      const reasonBox = walk(root).find(
        (node) => node.tag === "t-textarea" && node.props.placeholder === "请填写独立的自审原因"
      )!;
      (reasonBox.props.onInputValue as (val: string) => void)("紧急代办");
      const pwdBox = walk(root).find(
        (node) => node.tag === "t-input" && node.props.type === "password"
      )!;
      (pwdBox.props.onInputValue as (val: string) => void)("PlaintextSecret!99");
      const radioGroup = walk(root).find((node) => node.tag === "t-radio-group")!;
      (radioGroup.props.onSelectValue as (val: string) => void)("previous");
      const rejectPopconfirm = walk(root).find(
        (node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "reject"
      )!;
      (rejectPopconfirm.props.onTriggerVisibleChange as (v: boolean) => void)(true);
      await nextTick();
    };

    const expectAllCleared = () => {
      expect(
        walk(root).find((node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment")?.props.modelValue
      ).toBe("");
      expect(
        walk(root).find((node) => node.tag === "t-textarea" && node.props.placeholder === "请填写独立的自审原因")?.props.modelValue
      ).toBe("");
      expect(
        walk(root).find((node) => node.tag === "t-input" && node.props.type === "password")?.props.modelValue
      ).toBe("");
      expect(walk(root).find((node) => node.tag === "t-radio-group")?.props.modelValue).toBe("applicant");
      expect(
        walk(root).find((node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "reject")?.props.visible
      ).toBe(false);
      expect(walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-error")).toBeUndefined();
    };

    // 1. Route change resets all fields including plaintext password and return target
    await fillSensitiveFields();
    fakeRoute.fullPath = "/项目资金计划/plan-2?approvalQueue=1";
    await nextTick();
    expectAllCleared();

    // 2. resetKey change (e.g. dual-role next step on same record) resets all fields
    await fillSensitiveFields();
    resetKey.value = "step-1";
    await nextTick();
    expectAllCleared();

    // 3. Exposed reset() method resets all fields
    await fillSensitiveFields();
    panelRef.value?.reset();
    await nextTick();
    expectAllCleared();

    // 4. Continuous approval sameRecordNextStepSignal resets all sensitive fields even when route & resetKey stay unchanged
    await fillSensitiveFields();
    continuousApprovalSignalState.sameRecordNextStepSignal += 1;
    await nextTick();
    expectAllCleared();

    app.unmount();
  });

  it("keeps reject button label distinct from return button when both showReturn and showReject are true with previous target", async () => {
    const { root, app } = mountPanel({
      showApprove: true,
      showReturn: true,
      showReject: true,
      rejectLabel: "驳回终止",
      canReturnToPrevious: true
    });

    const radioGroup = walk(root).find((node) => node.tag === "t-radio-group");
    (radioGroup!.props.onSelectValue as (val: string) => void)("previous");
    await nextTick();

    const returnBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "return"
    );
    const rejectBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "reject"
    );
    expect(textOf(returnBtn!).trim()).toBe("退回上一审批节点重审");
    expect(textOf(rejectBtn!).trim()).toBe("驳回终止");
    app.unmount();
  });

  it("opens embedded JgApprovalDecisionSheet via openDecisionSheet() and reuses inline validation & events", async () => {
    const panelRef = ref<{
      reset: () => void;
      openDecisionSheet: (intent?: "approve" | "return" | "reject") => void;
    } | null>(null);
    const onApprove = vi.fn();
    const onReturn = vi.fn();
    const onReject = vi.fn();

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(JgInlineApprovalPanelClient, {
            ref: panelRef,
            title: "付款审批",
            nodeLabel: "董事长审批",
            showApprove: true,
            showReturn: true,
            showReject: true,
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
      })
    );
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
    app.mount(root);

    // Inline return button uses neutral outline (zero theme="warning")
    const inlineReturnBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "return"
    );
    expect(inlineReturnBtn?.props.theme).toBe("default");
    expect(walk(root).find((node) => node.props["data-testid"] === "jg-approval-decision-sheet")).toBeUndefined();

    // Open sheet via exposed openDecisionSheet()
    panelRef.value?.openDecisionSheet("return");
    await nextTick();

    const sheet = walk(root).find(
      (node) => node.props["data-testid"] === "jg-approval-decision-sheet"
    );
    expect(sheet).toBeDefined();
    expect(sheet?.props["data-intent"]).toBe("return");
    expect(textOf(sheet!)).toContain("付款方 / 付款单位");
    expect(textOf(sheet!)).toContain("云南建工总公司");
    expect(textOf(sheet!)).toContain("云南钢材供应链有限公司");
    expect(textOf(sheet!)).toContain("银行尾号 6789");
    expect(textOf(sheet!)).toContain("人民币大写：贰拾伍万陆仟元整");

    // Empty comment blocks sheet return and displays inline error inside sheet
    const sheetReturnBtn = walk(sheet!).find(
      (node) => node.tag === "t-button" && node.props["data-sheet-action"] === "return"
    )!;
    (sheetReturnBtn.props.onClick as () => void)();
    await nextTick();
    expect(onReturn).not.toHaveBeenCalled();
    expect(
      walk(sheet!).find((node) => node.props["data-testid"] === "decision-sheet-error")?.props.message
    ).toBe("请填写退回原因");

    // Tap quick comment chip "请补发票" -> return emits with comment
    const chip = walk(sheet!).find(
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
    const sheetApproveBtn = walk(sheet!).find(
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
  });

  it("enforces two-step confirmation when rejecting from mobile JgApprovalDecisionSheet if rejectRequireConfirm is true (default or explicit)", async () => {
    const panelRef = ref<{
      reset: () => void;
      openDecisionSheet: (intent?: "approve" | "return" | "reject") => void;
    } | null>(null);
    const onReject = vi.fn();

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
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
      })
    );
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
    app.mount(root);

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

  it("keeps final reject free of returnTarget when showReturn and showReject are both enabled even after selecting previous returnTarget", async () => {
    const onReject = vi.fn();
    const onReturn = vi.fn();
    const { root, app } = mountPanel({
      title: "付款审批",
      showApprove: true,
      showReturn: true,
      showReject: true,
      canReturnToPrevious: true,
      rejectRequireConfirm: false,
      comment: "不符合同约定，直接驳回",
      onReject,
      onReturn
    });

    const radioGroup = walk(root).find((node) => node.tag === "t-radio-group");
    expect(radioGroup).toBeDefined();
    (radioGroup!.props.onSelectValue as (val: string) => void)("previous");
    await nextTick();

    const rejectBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "reject"
    );
    const returnBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "return"
    );
    expect(rejectBtn).toBeDefined();
    expect(returnBtn).toBeDefined();

    (rejectBtn!.props.onClick as () => void)();
    await nextTick();
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onReject).toHaveBeenCalledWith({
      comment: "不符合同约定，直接驳回",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    expect(onReject.mock.calls[0][0]).not.toHaveProperty("returnTarget");

    (returnBtn!.props.onClick as () => void)();
    await nextTick();
    expect(onReturn).toHaveBeenCalledTimes(1);
    expect(onReturn).toHaveBeenCalledWith({
      comment: "不符合同约定，直接驳回",
      selfReviewReason: "",
      confirmationPassword: "",
      returnTarget: "previous"
    });

    app.unmount();
  });

  it("blocks approve popconfirm before opening when self-review fields or extraValidationError fail, shows toast + bottom error + field highlights, scrolls/focuses missing field, and passes selfReviewMessage", async () => {
    toastWarningSpy.mockClear();
    scrollIntoViewSpy.mockClear();
    focusControlSpy.mockClear();

    const onApprove = vi.fn();
    const proxyMessage =
      "本单由经办人代您提交，但报销人为您本人且已进入您的审批节点。按内控规定，请说明自审原因并输入当前登录密码。";
    const panelRef = ref<{
      reset: () => void;
      openDecisionSheet: (intent?: "approve" | "return" | "reject") => void;
    } | null>(null);

    const root = makeNode("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(JgInlineApprovalPanelClient, {
            ref: panelRef,
            showApprove: true,
            requiresSelfReview: true,
            selfReviewMessage: proxyMessage,
            onApprove
          })
      })
    );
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
    app.mount(root);

    // Custom selfReviewMessage & required labels rendered cleanly
    const selfReviewWrapper = walk(root).find(
      (node) => node.props["data-testid"] === "self-review-fields"
    );
    expect(selfReviewWrapper).toBeDefined();
    expect(textOf(selfReviewWrapper!)).toContain(proxyMessage);
    expect(textOf(selfReviewWrapper!)).toContain("自审原因");
    expect(textOf(selfReviewWrapper!)).toContain("当前登录密码");

    const approvePopconfirm = walk(root).find(
      (node) => node.tag === "t-popconfirm" && node.props["data-popconfirm-action"] === "approve"
    )!;
    const approveBtn = walk(approvePopconfirm).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "approve"
    )!;
    expect(approvePopconfirm.props.visible).toBe(false);

    // Simulate real browser click firing both button @click and popconfirm @visible-change(true) in same tick
    (approveBtn.props.onClick as () => void)();
    (approvePopconfirm.props.onTriggerVisibleChange as (v: boolean) => void)(true);
    await nextTick();

    expect(approvePopconfirm.props.visible).toBe(false);
    expect(onApprove).not.toHaveBeenCalled();
    expect(toastWarningSpy).toHaveBeenCalledTimes(1);
    expect(toastWarningSpy).toHaveBeenCalledWith("请填写自审原因");
    expect(
      walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-error")?.props.message
    ).toBe("请填写自审原因");
    expect(
      textOf(
        walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-actions-error")!
      ).trim()
    ).toBe("请填写自审原因");

    // Both missing self-review fields get error status & messages, and reason field is scrolled & focused
    const reasonTextarea = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "self-review-reason"
    )!;
    const passwordInput = walk(root).find(
      (node) => node.tag === "t-input" && node.props["data-testid"] === "self-review-password"
    )!;
    expect(reasonTextarea.props.status).toBe("error");
    expect(passwordInput.props.status).toBe("error");
    expect(
      textOf(walk(root).find((node) => node.props["data-testid"] === "self-review-reason-error")!).trim()
    ).toBe("请填写自审原因");
    expect(
      textOf(walk(root).find((node) => node.props["data-testid"] === "self-review-password-error")!).trim()
    ).toBe("请输入当前密码");
    expect(scrollIntoViewSpy).toHaveBeenCalledWith("self-review-reason-field", {
      behavior: "smooth",
      block: "center"
    });
    expect(focusControlSpy).toHaveBeenCalledWith("self-review-reason", { preventScroll: true });

    // Typing into self-review reason clears reason error immediately
    (reasonTextarea.props.onInputValue as (val: string) => void)("本人为报销人，核对票据无误");
    await nextTick();
    expect(reasonTextarea.props.status).toBe("default");
    expect(walk(root).find((node) => node.props["data-testid"] === "self-review-reason-error")).toBeUndefined();

    // Click approve again with password still empty -> still blocks popconfirm, warns & focuses password
    toastWarningSpy.mockClear();
    scrollIntoViewSpy.mockClear();
    focusControlSpy.mockClear();
    (approvePopconfirm.props.onTriggerVisibleChange as (v: boolean) => void)(true);
    await nextTick();
    expect(approvePopconfirm.props.visible).toBe(false);
    expect(toastWarningSpy).toHaveBeenCalledTimes(1);
    expect(toastWarningSpy).toHaveBeenCalledWith("请输入当前密码");
    expect(passwordInput.props.status).toBe("error");
    expect(scrollIntoViewSpy).toHaveBeenCalledWith("self-review-password-field", {
      behavior: "smooth",
      block: "center"
    });
    expect(focusControlSpy).toHaveBeenCalledWith("self-review-password", { preventScroll: true });

    // Fill password -> clears password error, popconfirm now opens and confirms cleanly
    (passwordInput.props.onInputValue as (val: string) => void)("Pass#2026");
    await nextTick();
    expect(passwordInput.props.status).toBe("default");
    expect(walk(root).find((node) => node.props["data-testid"] === "self-review-password-error")).toBeUndefined();

    (approvePopconfirm.props.onTriggerVisibleChange as (v: boolean) => void)(true);
    await nextTick();
    expect(approvePopconfirm.props.visible).toBe(true);

    (approvePopconfirm.props.onTriggerConfirm as () => void)();
    await nextTick();
    expect(approvePopconfirm.props.visible).toBe(false);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledWith({
      comment: "",
      selfReviewReason: "本人为报销人，核对票据无误",
      confirmationPassword: "Pass#2026"
    });

    // Embedded decision sheet also receives custom selfReviewMessage
    panelRef.value?.openDecisionSheet("approve");
    await nextTick();
    const sheet = walk(root).find(
      (node) => node.props["data-testid"] === "jg-approval-decision-sheet"
    )!;
    expect(textOf(sheet)).toContain(proxyMessage);

    app.unmount();
  });

  it("renders updated neutral default self-review message when selfReviewMessage is omitted and highlights comment error on empty return/reject", async () => {
    toastWarningSpy.mockClear();
    focusControlSpy.mockClear();

    const { root, app } = mountPanel({
      showApprove: true,
      showReturn: true,
      requiresSelfReview: true
    });

    const selfReviewAlert = walk(root).find(
      (node) => node.props["data-testid"] === "self-review-alert"
    );
    expect(selfReviewAlert?.props.message).toBe(
      "当前单据与您本人关联（您是报销人/申请人或发起人），且已进入您的审批节点。按内控规定，请说明自审原因并输入当前登录密码。"
    );

    const returnBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-action"] === "return"
    )!;
    (returnBtn.props.onClick as () => void)();
    await nextTick();

    const commentBox = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "jg-inline-approval-comment"
    )!;
    expect(commentBox.props.status).toBe("error");
    expect(
      textOf(walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-comment-error")!).trim()
    ).toBe("请填写退回原因");
    expect(toastWarningSpy).toHaveBeenCalledWith("请填写退回原因");
    expect(focusControlSpy).toHaveBeenCalledWith("jg-inline-approval-comment", { preventScroll: true });

    // Typing comment clears field error state immediately
    (commentBox.props.onInputValue as (val: string) => void)("请补齐附件");
    await nextTick();
    expect(commentBox.props.status).toBe("default");
    expect(walk(root).find((node) => node.props["data-testid"] === "jg-inline-approval-comment-error")).toBeUndefined();

    app.unmount();
  });

  it("enforces zero-modal architecture, --jg-* tokens, and mobile <= 767px full-width 44px touch targets", () => {
    const source = readFileSync(new URL("./JgInlineApprovalPanel.vue", import.meta.url), "utf8");
    expect(source).not.toMatch(/<t-dialog\b/i);
    expect(source).not.toMatch(/<t-drawer\b/i);
    expect(source).not.toMatch(/theme="warning"/i);
    expect(source).toContain("<t-popconfirm");
    expect(source).toContain("<JgApprovalDecisionSheet");
    expect(source).toContain("var(--jg-color-brand)");
    expect(source).toContain("var(--jg-color-bg-surface)");
    expect(source).toContain("var(--jg-color-border)");
    expect(source).toContain("@media (max-width: 767px)");
    expect(source).toContain("min-height: 44px");
    expect(source).toContain("width: 100%");
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
