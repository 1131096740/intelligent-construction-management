import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as sharedDomain from "@jiangkong/shared-domain";
import * as errorMessageModule from "../../api/error-message";
import type { WorkCompletionEntry } from "../../api/core-flow-read.api";

const coreFlowMock = {
  fetchWorkCompletions: vi.fn(),
  reviewWorkCompletion: vi.fn(),
  reviseWorkCompletionDraft: vi.fn(),
  saveWorkCompletionDraft: vi.fn(),
  submitWorkCompletion: vi.fn(),
  withdrawWorkCompletion: vi.fn()
};

const handleStolenMock = vi.fn().mockResolvedValue({
  handledAsStolen: false,
  errorMessage: "操作失败"
});

const loadedHandlers = new Map<string, (progress: { canReturnToPrevious?: boolean } | null) => void>();

function compileWorkCompletionSection(): Vue.Component {
  const file = "./ContractWorkCompletionSection.vue";
  const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const client = compileScript(descriptor, { id: file, inlineTemplate: true });
  const compiled = ts.transpileModule(client.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  const deps: Record<string, unknown> = {
    vue: Vue,
    "@jiangkong/shared-domain": sharedDomain,
    "../../api/error-message": errorMessageModule,
    "../../api/core-flow-read.api": coreFlowMock,
    "../../stores/continuous-approval.store": {
      useContinuousApprovalStore: () => ({
        handleActionErrorAndCheckStolen: handleStolenMock
      })
    },
    "../../components/ApprovalProgressPanel.vue": {
      default: defineComponent({
        props: {
          businessType: { type: String, default: "" },
          businessId: { type: String, default: "" },
          refreshKey: { type: String, default: "" }
        },
        emits: ["loaded"],
        setup(props, { emit }) {
          loadedHandlers.set(props.businessId, (progress) => emit("loaded", progress));
          return () =>
            h("approval-progress-panel", {
              businessType: props.businessType,
              businessId: props.businessId,
              refreshKey: props.refreshKey
            });
        }
      })
    },
    "../../components/JgMoneyInput.vue": {
      default: defineComponent({
        props: { modelValue: { type: String, default: "" } },
        emits: ["update:modelValue"],
        setup(props, { emit }) {
          return () => h("input", {
            modelValue: props.modelValue,
            "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v)
          });
        }
      })
    }
  };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

const ContractWorkCompletionSection = compileWorkCompletionSection();

interface StubNode {
  tag: string;
  props: Record<string, unknown>;
  text: string;
  children: StubNode[];
  parent: StubNode | null;
}

function mk(tag: string, text = ""): StubNode {
  return { tag, props: {}, text, children: [], parent: null };
}

const renderer = createRenderer<StubNode, StubNode>({
  createElement: mk,
  createText: (t) => mk("text", t),
  createComment: (t) => mk("comment", t),
  insert(el, parent, anchor) {
    el.parent = parent;
    const idx = anchor ? parent.children.indexOf(anchor) : -1;
    if (idx >= 0) parent.children.splice(idx, 0, el);
    else parent.children.push(el);
  },
  remove(el) {
    if (el.parent) el.parent.children = el.parent.children.filter((c) => c !== el);
  },
  setText(n, t) { n.text = t; },
  setElementText(n, t) { n.text = t; },
  parentNode: (n) => n.parent,
  nextSibling: (n) => {
    if (!n.parent) return null;
    const idx = n.parent.children.indexOf(n);
    return idx >= 0 ? n.parent.children[idx + 1] ?? null : null;
  },
  patchProp(el, key, _prev, next) { el.props[key] = next; }
});

function walk(node: StubNode): StubNode[] {
  return [node, ...node.children.flatMap(walk)];
}

function textOf(node: StubNode): string {
  return node.tag === "text" ? node.text : node.text + node.children.map(textOf).join("");
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function mountSection() {
  const root = mk("root");
  const app = renderer.createApp(ContractWorkCompletionSection, { versionId: "ver-1" });
  app.component("t-button", defineComponent({
    props: { type: { type: String, default: "button" } },
    emits: ["click"],
    setup(props, { slots, emit }) {
      return () => h("button", { type: props.type, onClick: () => emit("click") }, slots.default?.());
    }
  }));
  app.component("t-dialog", defineComponent({
    props: { visible: Boolean, header: { type: String, default: "" } },
    emits: ["update:visible"],
    setup(props, { slots }) {
      return () => (props.visible ? h("dialog", { header: props.header }, slots.default?.()) : null);
    }
  }));
  app.component("t-alert", defineComponent({
    props: { message: { type: String, default: "" } },
    setup(props) { return () => h("alert", { message: props.message }, props.message); }
  }));
  app.component("t-textarea", defineComponent({
    props: { modelValue: { type: String, default: "" } },
    emits: ["update:modelValue"],
    setup(props, { emit }) {
      return () => h("textarea", {
        modelValue: props.modelValue,
        "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v)
      });
    }
  }));
  app.component("t-input", defineComponent({
    props: { modelValue: { type: String, default: "" }, type: { type: String, default: "text" } },
    emits: ["update:modelValue"],
    setup(props, { emit }) {
      return () => h("input", {
        modelValue: props.modelValue,
        type: props.type,
        "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v)
      });
    }
  }));
  app.mount(root);
  return { root, app };
}

function makeEntry(overrides: Partial<WorkCompletionEntry> = {}): WorkCompletionEntry {
  return {
    id: "wc-1",
    work: "主体混凝土浇筑",
    amountYuan: "50000.0000",
    status: "in_approval",
    approvalInstanceId: "inst-1",
    exceedsContractAmount: false,
    rejectionReason: null,
    canRevise: false,
    canSubmit: false,
    canWithdrawApproval: false,
    duties: [
      { index: 1, name: "合同部确认", canReview: true, selfReview: false }
    ],
    ...overrides
  } as unknown as WorkCompletionEntry;
}

describe("ContractWorkCompletionSection progressReloadNonce & serial refresh", () => {
  afterEach(() => {
    vi.clearAllMocks();
    loadedHandlers.clear();
  });

  it("increments per-entry ApprovalProgressPanel refreshKey without disturbing sibling entries and resets stale canReturnToPrevious across mid-chain serial approve, return_to_previous, withdraw, and submit", async () => {
    const midChainEntry = makeEntry();
    const siblingEntry = makeEntry({
      id: "wc-2",
      work: "二次结构砌筑",
      approvalInstanceId: "inst-2",
      duties: []
    });
    const draftEntry = makeEntry({
      status: "draft",
      canSubmit: true,
      canWithdrawApproval: false,
      duties: []
    });
    const withdrawableEntry = makeEntry({
      status: "in_approval",
      canWithdrawApproval: true,
      duties: []
    });

    coreFlowMock.fetchWorkCompletions
      .mockResolvedValueOnce({ canRegister: false, entries: [midChainEntry, siblingEntry] })
      .mockResolvedValueOnce({ canRegister: false, entries: [midChainEntry, siblingEntry] }) // after approve (still in_approval + same approvalInstanceId!)
      .mockResolvedValueOnce({ canRegister: false, entries: [withdrawableEntry, siblingEntry] }) // after return_to_previous (still in_approval + same approvalInstanceId!)
      .mockResolvedValueOnce({ canRegister: false, entries: [draftEntry, siblingEntry] }) // after withdraw
      .mockResolvedValueOnce({ canRegister: false, entries: [midChainEntry, siblingEntry] }); // after submit

    coreFlowMock.reviewWorkCompletion.mockResolvedValue({ status: "in_approval" });
    coreFlowMock.withdrawWorkCompletion.mockResolvedValue({ status: "draft" });
    coreFlowMock.submitWorkCompletion.mockResolvedValue({ status: "in_approval" });

    const { root, app } = mountSection();
    await flush();

    const getPanel = (id = "wc-1") =>
      walk(root).find((n) => n.tag === "approval-progress-panel" && n.props.businessId === id)!;
    expect(getPanel("wc-1").props.refreshKey).toBe("wc-1:in_approval:inst-1:0");
    expect(getPanel("wc-2").props.refreshKey).toBe("wc-2:in_approval:inst-2:0");

    // Emit loaded with canReturnToPrevious = true (serial node K >= 1)
    loadedHandlers.get("wc-1")?.({ canReturnToPrevious: true });
    await flush();

    // Open review dialog -> "退回上一节点" is shown
    const openReviewBtn = () =>
      walk(root).find((n) => n.tag === "button" && textOf(n).includes("合同部确认确认"))!;
    (openReviewBtn().props.onClick as () => void)();
    await flush();
    expect(
      walk(root).some((n) => n.tag === "button" && textOf(n).includes("退回上一节点"))
    ).toBe(true);

    // 1) Mid-chain approve -> same id/status/approvalInstanceId, yet wc-1 refreshKey MUST bump while sibling wc-2 stays untouched!
    const reviewForm = walk(root).find((n) => n.tag === "form")!;
    await (reviewForm.props.onSubmit as (e: { preventDefault(): void }) => Promise<void>)({ preventDefault() {} });
    await flush();
    expect(getPanel("wc-1").props.refreshKey).toBe("wc-1:in_approval:inst-1:1");
    expect(getPanel("wc-2").props.refreshKey).toBe("wc-2:in_approval:inst-2:0");

    // Before next @loaded arrives, stale canReturnToPrevious was reset to false
    (openReviewBtn().props.onClick as () => void)();
    await flush();
    expect(
      walk(root).some((n) => n.tag === "button" && textOf(n).includes("退回上一节点"))
    ).toBe(false);

    // Emit fresh loaded canReturnToPrevious = true -> button reappears -> click return_to_previous
    loadedHandlers.get("wc-1")?.({ canReturnToPrevious: true });
    await flush();
    const commentBox = walk(root).find((n) => n.tag === "textarea")!;
    (commentBox.props["onUpdate:modelValue"] as (v: string) => void)("请项目经理补充签认量");
    await flush();
    const returnPrevBtn = walk(root).find(
      (n) => n.tag === "button" && textOf(n).includes("退回上一节点")
    )!;
    (returnPrevBtn.props.onClick as () => void)();
    await flush();
    expect(coreFlowMock.reviewWorkCompletion).toHaveBeenLastCalledWith(
      "ver-1",
      "wc-1",
      expect.objectContaining({ decision: "return_to_previous", comment: "请项目经理补充签认量" })
    );
    expect(getPanel("wc-1").props.refreshKey).toBe("wc-1:in_approval:inst-1:2");
    expect(getPanel("wc-2").props.refreshKey).toBe("wc-2:in_approval:inst-2:0");

    // 2) Withdraw -> refreshKey bumps only for wc-1 (3)
    const withdrawBtn = walk(root).find((n) => n.tag === "button" && textOf(n).includes("撤回审批"))!;
    (withdrawBtn.props.onClick as () => void)();
    await flush();
    const withdrawForm = walk(root).find((n) => n.tag === "form")!;
    await (withdrawForm.props.onSubmit as (e: { preventDefault(): void }) => Promise<void>)({ preventDefault() {} });
    await flush();
    expect(getPanel("wc-1").props.refreshKey).toBe("wc-1:draft:inst-1:3");
    expect(getPanel("wc-2").props.refreshKey).toBe("wc-2:in_approval:inst-2:0");

    // 3) Submit -> refreshKey bumps only for wc-1 (4)
    const submitBtn = walk(root).find((n) => n.tag === "button" && textOf(n).includes("提交三职责确认"))!;
    (submitBtn.props.onClick as () => void)();
    await flush();
    expect(getPanel("wc-1").props.refreshKey).toBe("wc-1:in_approval:inst-1:4");
    expect(getPanel("wc-2").props.refreshKey).toBe("wc-2:in_approval:inst-2:0");

    app.unmount();
  });
});
