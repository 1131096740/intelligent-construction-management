import { readFileSync } from "node:fs";
import * as sharedDomain from "@jiangkong/shared-domain";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as imeModule from "../lib/ime";
import * as rmbUppercaseModule from "../lib/rmb-uppercase";
import {
  DEFAULT_APPROVAL_QUICK_COMMENTS,
  appendApprovalQuickComment,
  extractBankAccountTail4,
  extractNumericYuanText,
  isValidExplicitCents,
  resolveDecisionSheetHeaderNode
} from "./JgApprovalDecisionSheet.vue";
import {
  DEFAULT_SELF_REVIEW_MESSAGE,
  DEFAULT_SELF_REVIEW_QUICK_REASONS
} from "./ApprovalSelfReviewFields.vue";
import * as jgAmountConfig from "./jg-amount.config";
import * as jgStatusTagConfig from "./jg-status-tag.config";

interface TestNode {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
}

const makeNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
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

const ApprovalSelfReviewFieldsClient = compileSfc("./ApprovalSelfReviewFields.vue", (name: string) => {
  if (name === "../lib/ime") return imeModule;
  throw new Error(`Unexpected dependency in ApprovalSelfReviewFields: ${name}`);
});
const JgActionButtonClient = compileSfc("./JgActionButton.vue");
const JgStatusTagClient = compileSfc("./JgStatusTag.vue", (name: string) => {
  if (name === "./jg-status-tag.config") return jgStatusTagConfig;
  throw new Error(`Unexpected dependency in JgStatusTag: ${name}`);
});
const JgCopyTextStub = defineComponent({
  name: "JgCopyText",
  setup(_props, { slots }) {
    return () => h("span", slots.default?.());
  }
});
const JgAmountClient = compileSfc("./JgAmount.vue", (name: string) => {
  if (name === "./jg-amount.config") return jgAmountConfig;
  if (name === "./JgCopyText.vue") return { __esModule: true, default: JgCopyTextStub };
  throw new Error(`Unexpected dependency in JgAmount: ${name}`);
});
const JgApprovalDecisionSheetClient = compileSfc("./JgApprovalDecisionSheet.vue", (name: string) => {
  if (name === "@jiangkong/shared-domain") return sharedDomain;
  if (name === "../lib/rmb-uppercase") return rmbUppercaseModule;
  if (name === "./ApprovalSelfReviewFields.vue") {
    return {
      __esModule: true,
      default: ApprovalSelfReviewFieldsClient,
      DEFAULT_SELF_REVIEW_QUICK_REASONS,
      DEFAULT_SELF_REVIEW_MESSAGE
    };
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
              onTriggerVisibleChange: (next: boolean) => emit("update:visible", next),
              onTriggerTDesignClose: () => {
                emit("close");
                emit("update:visible", false);
              }
            },
            [slots.header?.(), slots.default?.(), slots.footer?.()]
          )
        : null;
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
  setup(props, { attrs }) {
    return () =>
      h("t-alert", { ...attrs, theme: props.theme, title: props.title, message: props.message }, [
        props.title ? h("span", props.title) : null,
        props.message ? h("span", props.message) : null
      ]);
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

const textareaFocusSpy = vi.fn();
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
    expose({ focus: textareaFocusSpy });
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

const inputFocusSpy = vi.fn();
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
    expose({ focus: inputFocusSpy });
    return () =>
      h("t-input", {
        ...attrs,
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

const TTooltipStub = defineComponent({
  name: "TTooltip",
  inheritAttrs: false,
  setup(_props, { attrs, slots }) {
    return () => h("t-tooltip", attrs, slots.default?.());
  }
});

const TTagStub = defineComponent({
  name: "TTag",
  inheritAttrs: false,
  setup(_props, { attrs, slots }) {
    return () => h("t-tag", attrs, slots.default?.());
  }
});

const TRadioGroupStub = defineComponent({
  name: "TRadioGroup",
  inheritAttrs: false,
  props: {
    modelValue: { type: String, default: "applicant" }
  },
  emits: ["update:modelValue"],
  setup(props, { attrs, slots, emit }) {
    return () =>
      h(
        "t-radio-group",
        {
          ...attrs,
          modelValue: props.modelValue,
          onSelectValue: (val: string) => emit("update:modelValue", val)
        },
        slots.default?.()
      );
  }
});

const TRadioStub = defineComponent({
  name: "TRadio",
  inheritAttrs: false,
  props: { value: { type: String, default: "" } },
  setup(props, { attrs, slots }) {
    return () => h("t-radio", { ...attrs, value: props.value }, slots.default?.());
  }
});

function mountSheet(renderFn: () => ReturnType<typeof h>) {
  const root = makeNode("root");
  const app = renderer.createApp(defineComponent({ render: renderFn }));
  app.component("TDialog", TDialogStub);
  app.component("TAlert", TAlertStub);
  app.component("TButton", TButtonStub);
  app.component("TTextarea", TTextareaStub);
  app.component("TInput", TInputStub);
  app.component("TTooltip", TTooltipStub);
  app.component("TTag", TTagStub);
  app.component("TRadioGroup", TRadioGroupStub);
  app.component("TRadio", TRadioStub);
  app.mount(root);
  return { root, app };
}

describe("JgApprovalDecisionSheet", () => {
  it("extracts last 4 digits safely from bank accounts and explicit tail4", () => {
    expect(extractBankAccountTail4("6222 0210 0112 3456 789")).toBe("6789");
    expect(extractBankAccountTail4("6222-0210-8888", "9999")).toBe("9999");
    expect(extractBankAccountTail4("")).toBe("");
  });

  it("renders full payer name above payee name, bank tail 4, exact JgAmount, >=14px RMB uppercase, and standard #footer", () => {
    const { root, app } = mountSheet(() =>
      h(JgApprovalDecisionSheetClient, {
        visible: true,
        title: "钢材采购合同 · 5月材料结算付款申请",
        nodeLabel: "总经理审批",
        payerName: "云南建工集团有限公司",
        payerLabel: "付款方 / 付款单位",
        payeeName: "云南滇中建工建材供应链管理有限责任公司昆明分公司",
        payeeLabel: "收款户名 / 收款方",
        payeeBankAccount: "6222 0210 0112 3456 789",
        amountCents: "25600000",
        showApprove: true,
        showReturn: true,
        showReject: true
      })
    );

    const dialog = walk(root).find((node) => node.tag === "t-dialog");
    expect(dialog?.props.attach).toBe("body");
    expect(dialog?.props.footer).toBe(true);
    expect(dialog?.props.destroyOnClose).toBe(true);
    expect(Number(dialog?.props.zIndex)).toBeLessThanOrEqual(2600);

    const summarySection = walk(root).find((node) => node.props["data-testid"] === "decision-sheet-summary");
    const summaryText = textOf(summarySection!);
    const payerIdx = summaryText.indexOf("云南建工集团有限公司");
    const payeeIdx = summaryText.indexOf("云南滇中建工建材供应链管理有限责任公司昆明分公司");
    const tailIdx = summaryText.indexOf("银行尾号 6789");
    const rmbIdx = summaryText.indexOf("人民币大写：贰拾伍万陆仟元整");
    expect(payerIdx).toBeGreaterThanOrEqual(0);
    expect(payeeIdx).toBeGreaterThan(payerIdx);
    expect(tailIdx).toBeGreaterThan(payeeIdx);
    expect(rmbIdx).toBeGreaterThan(tailIdx);

    const payerNode = walk(root).find((node) => node.props["data-testid"] === "decision-sheet-payer");
    expect(textOf(payerNode!)).toBe("云南建工集团有限公司");

    const payeeNode = walk(root).find((node) => node.props["data-testid"] === "decision-sheet-payee");
    expect(textOf(payeeNode!)).toBe("云南滇中建工建材供应链管理有限责任公司昆明分公司");

    const tailNode = walk(root).find((node) => node.props["data-testid"] === "decision-sheet-bank-tail");
    expect(textOf(tailNode!)).toBe("银行尾号 6789");

    const amountNode = walk(root).find((node) => node.props["data-testid"] === "decision-sheet-amount");
    expect(textOf(amountNode!)).toBe("¥256,000.00");

    const rmbNode = walk(root).find((node) => node.props["data-testid"] === "decision-sheet-rmb-uppercase");
    expect(textOf(rmbNode!).trim()).toBe("人民币大写：贰拾伍万陆仟元整");

    app.unmount();
  });

  it("fills approval comment via one-tap quick chips and allows editing before emitting actions", async () => {
    const comment = ref("");
    const onApprove = vi.fn();
    const onReturn = vi.fn();
    const onReject = vi.fn();

    const { root, app } = mountSheet(() =>
      h(JgApprovalDecisionSheetClient, {
        visible: true,
        payeeName: "昆明钢材公司",
        amountText: "¥12,500.50",
        comment: comment.value,
        "onUpdate:comment": (val: string) => {
          comment.value = val;
        },
        showApprove: true,
        showReturn: true,
        showReject: true,
        onApprove,
        onReturn,
        onReject
      })
    );

    // All 5 quick comment chips rendered as t-button outline (zero raw t-tag)
    for (const chip of DEFAULT_APPROVAL_QUICK_COMMENTS) {
      const chipBtn = walk(root).find(
        (node) => node.tag === "t-button" && node.props["data-quick-comment"] === chip
      );
      expect(chipBtn).toBeDefined();
      expect(chipBtn?.props.variant).toBe("outline");
      expect(chipBtn?.props.size).toBe("small");
    }
    expect(walk(root).filter((node) => node.tag === "t-tag")).toHaveLength(0);

    // Tap "请补发票" -> fills comment; tapping a second chip appends instead of overwriting
    const invoiceChip = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-quick-comment"] === "请补发票"
    )!;
    (invoiceChip.props.onClick as () => void)();
    await nextTick();
    expect(comment.value).toBe("请补发票");

    const amountChip = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-quick-comment"] === "金额请核实"
    )!;
    (amountChip.props.onClick as () => void)();
    await nextTick();
    expect(comment.value).toBe("请补发票；金额请核实");

    // Continue editing comment in textarea
    const textarea = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "decision-sheet-comment"
    )!;
    (textarea.props.onInputValue as (val: string) => void)("请补发票，专票抬头需核对");
    await nextTick();
    expect(comment.value).toBe("请补发票，专票抬头需核对");

    // Verify anti-misclick themes & plain-Chinese consequence hints (reject downgraded to danger text link)
    const returnBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-sheet-action"] === "return"
    )!;
    expect(returnBtn.props.theme).toBe("default");
    expect(returnBtn.props.variant).toBe("outline");
    expect(
      textOf(walk(root).find((node) => node.props["data-testid"] === "decision-sheet-return-hint")!).trim()
    ).toBe("回到发起人手上，修改后可重提");

    const rejectBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-sheet-action"] === "reject"
    )!;
    expect(rejectBtn.props.theme).toBe("danger");
    expect(rejectBtn.props.variant).toBe("text");
    expect(
      textOf(walk(root).find((node) => node.props["data-testid"] === "decision-sheet-reject-hint")!).trim()
    ).toBe("整单作废，不可重提");

    const approveBtn = walk(root).find(
      (node) => node.tag === "t-button" && node.props["data-sheet-action"] === "approve"
    )!;
    expect(approveBtn.props.theme).toBe("primary");
    expect(textOf(approveBtn).trim()).toBe("确认同意");

    (returnBtn.props.onClick as () => void)();
    (rejectBtn.props.onClick as () => void)();
    (approveBtn.props.onClick as () => void)();
    expect(onReturn).toHaveBeenCalledTimes(1);
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledTimes(1);

    app.unmount();
  });

  it("renders a single compact warm-yellow self-review notice (no duplicate yellow boxes), quick self-review chips that replace cleanly, and large non-clearable password input", async () => {
    inputFocusSpy.mockClear();
    const selfReviewReason = ref("");
    const confirmationPassword = ref("");
    const { root, app } = mountSheet(() =>
      h(JgApprovalDecisionSheetClient, {
        visible: true,
        payeeName: "昆明钢材公司",
        amountText: "¥8,800.00",
        requiresSelfReview: true,
        selfReviewReason: selfReviewReason.value,
        confirmationPassword: confirmationPassword.value,
        "onUpdate:selfReviewReason": (val: string) => {
          selfReviewReason.value = val;
        },
        "onUpdate:confirmationPassword": (val: string) => {
          confirmationPassword.value = val;
        }
      })
    );

    const selfReviewBlock = walk(root).find(
      (node) => node.props["data-testid"] === "decision-sheet-self-review"
    );
    expect(selfReviewBlock).toBeDefined();

    // No duplicate hardcoded yellow notice box and no tall t-alert inside compact self-review
    expect(
      walk(selfReviewBlock!).find((node) => node.props["data-testid"] === "decision-sheet-self-review-notice")
    ).toBeUndefined();
    expect(
      walk(selfReviewBlock!).find((node) => node.props["data-testid"] === "self-review-alert")
    ).toBeUndefined();
    const compactNotice = walk(selfReviewBlock!).find(
      (node) => node.props["data-testid"] === "self-review-compact-notice"
    );
    expect(compactNotice).toBeDefined();
    expect(textOf(compactNotice!).trim()).toBe(DEFAULT_SELF_REVIEW_MESSAGE);

    // Quick self-review reason chips replace (never concatenate) and auto-focus password on desktop
    const chip1 = walk(selfReviewBlock!).find(
      (node) => node.tag === "t-button" && node.props["data-quick-reason"] === DEFAULT_SELF_REVIEW_QUICK_REASONS[0]
    )!;
    const chip2 = walk(selfReviewBlock!).find(
      (node) => node.tag === "t-button" && node.props["data-quick-reason"] === DEFAULT_SELF_REVIEW_QUICK_REASONS[1]
    )!;
    expect(chip1).toBeDefined();
    expect(chip2).toBeDefined();

    (chip1.props.onClick as () => void)();
    await nextTick();
    expect(selfReviewReason.value).toBe(DEFAULT_SELF_REVIEW_QUICK_REASONS[0]);
    expect(inputFocusSpy).toHaveBeenCalledTimes(1);

    (chip2.props.onClick as () => void)();
    await nextTick();
    expect(selfReviewReason.value).toBe(DEFAULT_SELF_REVIEW_QUICK_REASONS[1]);

    // Large password input with clearable=false and gentle 12px hint
    const pwdInput = walk(selfReviewBlock!).find(
      (node) => node.tag === "t-input" && node.props["data-testid"] === "self-review-password"
    )!;
    expect(pwdInput.props.size).toBe("large");
    expect(pwdInput.props.clearable).toBe(false);
    expect(
      textOf(walk(selfReviewBlock!).find((node) => node.props["data-testid"] === "self-review-password-hint")!).trim()
    ).toBe("使用您登录建工智管的账号密码（忘记请联系管理员）");

    app.unmount();
  });

  it("emits close exactly once on TDesign close and immediately clears plaintext password", async () => {
    const visible = ref(true);
    const password = ref("Sensitive#2026");
    const onClose = vi.fn();

    const { root, app } = mountSheet(() =>
      h(JgApprovalDecisionSheetClient, {
        visible: visible.value,
        requiresSelfReview: true,
        confirmationPassword: password.value,
        "onUpdate:visible": (val: boolean) => {
          visible.value = val;
        },
        "onUpdate:confirmationPassword": (val: string) => {
          password.value = val;
        },
        onClose
      })
    );

    const dialog = walk(root).find((node) => node.tag === "t-dialog")!;
    // Simulate TDesign emitting both `close` and `update:visible(false)` on ESC/X/overlay
    (dialog.props.onTriggerTDesignClose as () => void)();
    await nextTick();

    expect(visible.value).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(password.value).toBe("");

    app.unmount();
  });

  it("normalizes Unicode minus, leading plus, and invalid amountCents fallback cleanly", () => {
    expect(extractNumericYuanText("−¥1,200.50")).toBe("-1200.50");
    expect(extractNumericYuanText("+¥1,200.50")).toBe("1200.50");
    expect(isValidExplicitCents("25600000")).toBe(true);
    expect(isValidExplicitCents("abc")).toBe(false);
    expect(isValidExplicitCents(Number.NaN)).toBe(false);

    const { root, app } = mountSheet(() =>
      h(JgApprovalDecisionSheetClient, {
        visible: true,
        payeeName: "昆明钢材公司",
        amountCents: "abc",
        amountText: "−¥1,200.50",
        requiresSelfReview: true,
        busy: true
      })
    );

    const rmbNode = walk(root).find((node) => node.props["data-testid"] === "decision-sheet-rmb-uppercase");
    expect(textOf(rmbNode!).trim()).toContain("壹仟贰佰元伍角");

    const selfReviewTextarea = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props.placeholder === "请填写独立的自审原因"
    );
    const selfReviewPassword = walk(root).find(
      (node) => node.tag === "t-input" && node.props.placeholder === "请输入当前密码"
    );
    expect(selfReviewTextarea?.props.disabled).toBe(true);
    expect(selfReviewPassword?.props.disabled).toBe(true);

    app.unmount();
  });

  it("prioritizes real approval node name in header, appends quick comments safely, auto-focuses on desktop return intent, and suppresses auto-focus on mobile viewport", async () => {
    expect(appendApprovalQuickComment("", "同意")).toBe("同意");
    expect(appendApprovalQuickComment("手工意见", "请补发票")).toBe("手工意见；请补发票");
    expect(appendApprovalQuickComment("手工意见，", "请补发票")).toBe("手工意见， 请补发票");
    expect(appendApprovalQuickComment("请补发票", "请补发票")).toBe("请补发票");

    expect(
      resolveDecisionSheetHeaderNode({ nodeName: "董事长审批", nodeLabel: "张总", panelTitle: "付款审批" })
    ).toEqual({ nodeBadge: "董事长审批", handlerHint: "张总" });
    expect(
      resolveDecisionSheetHeaderNode({ nodeName: "", nodeLabel: "张总", panelTitle: "付款审批" })
    ).toEqual({ nodeBadge: "付款审批", handlerHint: "张总" });
    expect(
      resolveDecisionSheetHeaderNode({ nodeName: "", nodeLabel: "财务主管复核", panelTitle: "付款审批" })
    ).toEqual({ nodeBadge: "财务主管复核", handlerHint: "" });

    // 1. Desktop viewport auto-focuses comment on return intent
    textareaFocusSpy.mockClear();
    const visible = ref(false);
    const { root, app } = mountSheet(() =>
      h(JgApprovalDecisionSheetClient, {
        visible: visible.value,
        title: "钢材付款申请",
        panelTitle: "付款审批",
        nodeLabel: "张总",
        initialIntent: "return",
        showApprove: true,
        showReturn: true
      })
    );

    visible.value = true;
    await nextTick();
    await nextTick();

    expect(textareaFocusSpy).toHaveBeenCalledTimes(1);
    const nodeBadge = walk(root).find((n) => n.props["data-testid"] === "decision-sheet-node-badge");
    expect(textOf(nodeBadge!)).toContain("付款审批");
    const handlerHint = walk(root).find((n) => n.props["data-testid"] === "decision-sheet-handler-hint");
    expect(textOf(handlerHint!)).toContain("待办人：张总");
    app.unmount();

    // 2. Mobile viewport (<= 767px) does NOT force-focus textarea on open (prevents keyboard covering summary)
    textareaFocusSpy.mockClear();
    vi.stubGlobal("window", {
      matchMedia: (query: string) => ({ matches: query.includes("max-width: 767px") })
    });
    try {
      const mobileVisible = ref(false);
      const mobile = mountSheet(() =>
        h(JgApprovalDecisionSheetClient, {
          visible: mobileVisible.value,
          title: "钢材付款申请",
          initialIntent: "return",
          showApprove: true,
          showReturn: true
        })
      );
      mobileVisible.value = true;
      await nextTick();
      await nextTick();
      expect(textareaFocusSpy).not.toHaveBeenCalled();
      mobile.app.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("passes selfReviewMessage, field-level errors, and highlights password input on server password errorCode", async () => {
    const customMsg = "本单由经办人代您提交，但报销人为您本人且已进入您的审批节点。";
    const { root, app } = mountSheet(() =>
      h(JgApprovalDecisionSheetClient, {
        visible: true,
        requiresSelfReview: true,
        selfReviewMessage: customMsg,
        commentError: "请填写驳回原因",
        selfReviewReasonError: "请填写自审原因",
        confirmationPasswordError: "请输入当前密码"
      })
    );

    expect(textOf(root)).toContain(customMsg);
    const commentBox = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "decision-sheet-comment"
    );
    expect(commentBox?.props.status).toBe("error");
    expect(
      textOf(walk(root).find((node) => node.props["data-testid"] === "decision-sheet-comment-error")!).trim()
    ).toBe("请填写驳回原因");

    const reasonBox = walk(root).find(
      (node) => node.tag === "t-textarea" && node.props["data-testid"] === "self-review-reason"
    );
    const pwdBox = walk(root).find(
      (node) => node.tag === "t-input" && node.props["data-testid"] === "self-review-password"
    );
    expect(reasonBox?.props.status).toBe("error");
    expect(pwdBox?.props.status).toBe("error");
    expect(
      textOf(walk(root).find((node) => node.props["data-testid"] === "self-review-reason-error")!).trim()
    ).toBe("请填写自审原因");
    expect(
      textOf(walk(root).find((node) => node.props["data-testid"] === "self-review-password-error")!).trim()
    ).toBe("请输入当前密码");

    app.unmount();

    // Server password error via errorCode marks password input error and auto-focuses
    inputFocusSpy.mockClear();
    const serverErr = ref("");
    const serverCode = ref<string | null>(null);
    const errMount = mountSheet(() =>
      h(JgApprovalDecisionSheetClient, {
        visible: true,
        requiresSelfReview: true,
        error: serverErr.value,
        errorCode: serverCode.value
      })
    );
    serverErr.value = "当前登录密码不正确";
    serverCode.value = "INVALID_CONFIRMATION_PASSWORD";
    await nextTick();
    await nextTick();
    const errPwdBox = walk(errMount.root).find(
      (node) => node.tag === "t-input" && node.props["data-testid"] === "self-review-password"
    );
    expect(errPwdBox?.props.status).toBe("error");
    expect(inputFocusSpy).toHaveBeenCalledTimes(1);
    errMount.app.unmount();
  });

  it("enforces zero <t-drawer>, zero theme=warning, >=14px RMB uppercase, >=16px button separation, standard #footer (no sticky body actions), single self-review notice, and mobile bottom-sheet rules", () => {
    const source = readFileSync(new URL("./JgApprovalDecisionSheet.vue", import.meta.url), "utf8");
    expect(source).not.toMatch(/<t-drawer\b/i);
    expect(source).not.toMatch(/theme\s*=\s*["']warning["']/i);
    expect(source).not.toMatch(/<t-tag\b/i);
    expect(source).not.toContain("jg-decision-sheet__self-review-notice");
    expect(source).not.toContain("position: sticky;");
    expect(source).toContain('attach="body"');
    expect(source).toContain(":destroy-on-close=\"true\"");
    expect(source).toContain("#footer");
    expect(source).toContain("var(--jg-radius-overlay)");
    expect(source).toContain("env(safe-area-inset-bottom)");
    expect(source).toContain("min-height: 44px;");
    expect(source).toContain("gap: var(--jg-space-lg);");
    expect(source).toContain("jg-decision-sheet__danger-zone");
    expect(source).toContain('html[data-keyboard="open"]');

    const rmbStyleBlock = source.match(/\.jg-decision-sheet__rmb-uppercase\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rmbStyleBlock).toContain("font-size: var(--jg-font-size-body);");
  });
});
