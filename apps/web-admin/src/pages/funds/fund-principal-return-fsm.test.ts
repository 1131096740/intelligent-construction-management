import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as sharedDomain from "@jiangkong/shared-domain";
import * as errorMessageModule from "../../api/error-message";
import * as bankFeeInputModule from "../../lib/bank-fee-input";
import * as paymentExecRoleModule from "../../lib/payment-execution-role";
import * as dateDisplayModule from "../../lib/date-display";
import * as moneyModule from "../../lib/money";
import * as ledgerHelpersModule from "./fund-account-ledger.helpers";
import type { PrincipalReturnReadModel } from "../../api/fund-principal-return.api";

const mocks = {
  actOnPrincipalReturn: vi.fn(),
  fetchPrincipalReturns: vi.fn(),
  reversePrincipalReturnPayment: vi.fn(),
  fetchApprovalProgress: vi.fn(),
  fetchFundAccounts: vi.fn(),
  readPrincipalReturnCommand: vi.fn(),
  runPrincipalReturnCommand: vi.fn(),
  routerPush: vi.fn(),
  routeParams: Vue.reactive({ applicationId: "app-1" })
};

function compileFundPrincipalReturns(): Vue.Component {
  const file = "./FundPrincipalReturns.vue";
  const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const client = compileScript(descriptor, { id: file, inlineTemplate: true });
  const compiled = ts.transpileModule(client.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  const deps: Record<string, unknown> = {
    vue: Vue,
    "@jiangkong/shared-domain": sharedDomain,
    "vue-router": {
      routeLocationKey: Symbol("route"),
      useRouter: () => ({ push: mocks.routerPush })
    },
    "../../stores/reactive-store": { getActiveStoreRegistry: () => null },
    "../../stores/continuous-approval.store": { useContinuousApprovalStore: vi.fn() },
    "../../auth/auth.store": {
      useAuthStore: () => ({
        user: {
          id: "u-director",
          name: "财务主管",
          roleKeys: ["finance_director"],
          globalRoleKeys: ["finance_director"]
        }
      })
    },
    "../../api/approval-progress.api": {
      fetchApprovalProgress: (...args: unknown[]) => mocks.fetchApprovalProgress(...args)
    },
    "../../api/fund-principal-return.api": {
      actOnPrincipalReturn: (...args: unknown[]) => mocks.actOnPrincipalReturn(...args),
      fetchPrincipalReturns: (...args: unknown[]) => mocks.fetchPrincipalReturns(...args),
      reversePrincipalReturnPayment: (...args: unknown[]) =>
        mocks.reversePrincipalReturnPayment(...args)
    },
    "../../api/fund-account.api": {
      fetchFundAccounts: (...args: unknown[]) => mocks.fetchFundAccounts(...args)
    },
    "../../api/error-message": errorMessageModule,
    "../../api/user-form-draft.api": {
      buildUserFormDraftRoutePath: () => "/draft"
    },
    "../../components/BusinessStatusSummary.vue": { default: defineComponent({ setup: () => () => h("div") }) },
    "../../components/DutySmsStatusPanel.vue": { default: defineComponent({ setup: () => () => h("div") }) },
    "../../components/BankFeeOptionalField.vue": { default: defineComponent({ setup: () => () => h("div") }) },
    "../../components/DirectorProxyPaymentField.vue": { default: defineComponent({ setup: () => () => h("div") }) },
    "../../components/JgVoidRemainingPaymentDialog.vue": {
      default: defineComponent({
        props: {
          visible: { type: Boolean, default: false },
          approvedYuanText: { type: String, default: "" },
          paidYuanText: { type: String, default: "" },
          remainingYuanText: { type: String, default: "" },
          isZeroPaid: { type: Boolean, default: false },
          errorMessage: { type: String, default: null }
        },
        emits: ["update:visible", "confirm"],
        setup(props, { emit }) {
          return () =>
            h("jg-void-dialog-stub", {
              visible: props.visible,
              approvedYuanText: props.approvedYuanText,
              paidYuanText: props.paidYuanText,
              remainingYuanText: props.remainingYuanText,
              isZeroPaid: props.isZeroPaid,
              errorMessage: props.errorMessage,
              onConfirm: (payload: { reason: string; confirmationPassword: string }) => emit("confirm", payload),
              "onUpdate:visible": (v: boolean) => emit("update:visible", v)
            });
        }
      })
    },
    "../../components/JgVoidRemainingAfterPayField.vue": { default: defineComponent({ setup: () => () => h("div") }) },
    "../../components/JgBusinessRecordLink.vue": { default: defineComponent({ setup: () => () => h("a") }) },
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
    },
    "../../components/JgFormDraftListPanel.vue": { default: defineComponent({ setup: () => () => h("div") }) },
    "../../api/bank-fee.api": {
      fetchBankFees: vi.fn().mockResolvedValue({ items: [], summary: {} })
    },
    "../../lib/bank-fee-input": bankFeeInputModule,
    "../../lib/payment-execution-role": paymentExecRoleModule,
    "../settings/approval-flow-readonly.config": {
      roleLabels: {
        comprehensive_director: "综合部主管",
        finance_director: "财务主管",
        chairman: "董事长"
      }
    },
    "../../lib/date-display": dateDisplayModule,
    "../../lib/money": moneyModule,
    "./fund-account-ledger.helpers": ledgerHelpersModule,
    "./principal-return-command": {
      readPrincipalReturnCommand: (...args: unknown[]) => mocks.readPrincipalReturnCommand(...args),
      runPrincipalReturnCommand: (...args: unknown[]) => mocks.runPrincipalReturnCommand(...args)
    }
  };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency in FundPrincipalReturns: ${name}`);
  }, exports);
  return exports.default;
}

function compileFundPrincipalReturnDetailPage(
  childStub: Vue.Component,
  progressStub: Vue.Component
): Vue.Component {
  const file = "./FundPrincipalReturnDetailPage.vue";
  const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const client = compileScript(descriptor, { id: file, inlineTemplate: true });
  const compiled = ts.transpileModule(client.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  const deps: Record<string, unknown> = {
    vue: Vue,
    "vue-router": {
      useRoute: () => ({ params: mocks.routeParams }),
      useRouter: () => ({ push: mocks.routerPush })
    },
    "../../api/fund-principal-return.api": {
      fetchPrincipalReturns: (...args: unknown[]) => mocks.fetchPrincipalReturns(...args)
    },
    "../../lib/date-display": dateDisplayModule,
    "../../components/ApprovalProgressPanel.vue": { default: progressStub },
    "../../components/JgDetailHeader.vue": {
      default: defineComponent({
        props: {
          status: { type: String, default: "" },
          title: { type: String, default: "" }
        },
        setup(props, { slots }) {
          return () => h("detail-header", { status: props.status, title: props.title }, slots.actions?.());
        }
      })
    },
    "../../components/JgWorkbenchShell.vue": {
      default: defineComponent({
        setup(_, { slots }) {
          return () => h("workbench-shell", {}, [slots.header?.(), slots.default?.()]);
        }
      })
    },
    "./FundPrincipalReturns.vue": { default: childStub }
  };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency in FundPrincipalReturnDetailPage: ${name}`);
  }, exports);
  return exports.default;
}

const FundPrincipalReturnsClient = compileFundPrincipalReturns();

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

function registerTDesignStubs(app: Vue.App) {
  app.component("t-button", defineComponent({
    emits: ["click"],
    setup(_, { slots, emit }) {
      return () => h("button", { onClick: () => emit("click") }, slots.default?.());
    }
  }));
  app.component("t-card", defineComponent({
    props: { title: { type: String, default: "" } },
    setup(props, { slots }) {
      return () => h("card", { title: props.title }, slots.default?.());
    }
  }));
  app.component("t-tag", defineComponent({
    setup(_, { slots }) { return () => h("tag", {}, slots.default?.()); }
  }));
  app.component("t-alert", defineComponent({
    props: { message: { type: String, default: "" } },
    setup(props) { return () => h("alert", { message: props.message }, props.message); }
  }));
  app.component("t-dialog", defineComponent({
    props: { visible: Boolean, header: { type: String, default: "" } },
    emits: ["confirm", "close"],
    setup(props, { slots, emit }) {
      return () =>
        props.visible
          ? h("dialog", { header: props.header, onConfirm: () => emit("confirm"), onClose: () => emit("close") }, slots.default?.())
          : null;
    }
  }));
  app.component("t-form", defineComponent({
    emits: ["submit"],
    setup(_, { slots, emit }) { return () => h("form", { onSubmit: () => emit("submit") }, slots.default?.()); }
  }));
  app.component("t-form-item", defineComponent({
    setup(_, { slots }) { return () => h("div", {}, slots.default?.()); }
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
  app.component("t-select", defineComponent({
    props: { modelValue: { type: String, default: "" } },
    emits: ["update:modelValue"],
    setup(props, { emit }) {
      return () => h("select", {
        modelValue: props.modelValue,
        "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v)
      });
    }
  }));
  app.component("t-date-picker", defineComponent({
    props: { modelValue: { type: String, default: "" } },
    emits: ["update:modelValue"],
    setup(props, { emit }) {
      return () => h("date-picker", {
        modelValue: props.modelValue,
        "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v)
      });
    }
  }));
}

function makePrincipalModel(
  applications: PrincipalReturnReadModel["items"][number]["applications"]
): PrincipalReturnReadModel {
  return {
    payableScopeKeys: ["company:co-1"],
    directorProxyPayableScopeKeys: [],
    canReversePayment: true,
    contributorSummaries: [],
    items: [
      {
        sourceKind: "advance_receipt",
        sourceId: "src-1",
        contributorName: "张老板",
        projectId: "proj-1",
        projectName: "昆明示范项目",
        principalYuan: "100000.0000",
        paidYuan: "0.0000",
        reservedYuan: "5000.0000",
        availableYuan: "95000.0000",
        canApply: false,
        applications
      }
    ]
  };
}

describe("FundPrincipalReturns & FundPrincipalReturnDetailPage FSM fixes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("navigator", { locks: {} });
    mocks.readPrincipalReturnCommand.mockReturnValue(null);
    mocks.fetchFundAccounts.mockResolvedValue({ accounts: [] });
    mocks.routeParams.applicationId = "app-1";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("queries fetchApprovalProgress on FundAccountsPage tab (no canReturnToPrevious prop) so serial K>=1 shows '退回上一节点', while legacy parallel and K=0 stay hidden", async () => {
    mocks.fetchPrincipalReturns.mockResolvedValue(
      makePrincipalModel([
        {
          id: "app-serial-k1",
          status: "pending",
          requestedYuan: "5000.0000",
          approvedYuan: null,
          paidYuan: "0.0000",
          revision: 1,
          approvalInstanceId: "inst-serial-k1",
          canApprove: true,
          approvalDuties: [{ nodeIndex: 1, roleKeys: ["finance_director"], requiresSelfPassword: false }],
          canWithdraw: false,
          canReduce: false,
          canPay: false,
          payments: []
        },
        {
          id: "app-parallel-k1",
          status: "pending",
          requestedYuan: "3000.0000",
          approvedYuan: null,
          paidYuan: "0.0000",
          revision: 1,
          approvalInstanceId: "inst-parallel-k1",
          canApprove: true,
          approvalDuties: [{ nodeIndex: 1, roleKeys: ["finance_director"], requiresSelfPassword: false }],
          canWithdraw: false,
          canReduce: false,
          canPay: false,
          payments: []
        },
        {
          id: "app-serial-k0",
          status: "pending",
          requestedYuan: "2000.0000",
          approvedYuan: null,
          paidYuan: "0.0000",
          revision: 1,
          approvalInstanceId: "inst-serial-k0",
          canApprove: true,
          approvalDuties: [{ nodeIndex: 0, roleKeys: ["comprehensive_director"], requiresSelfPassword: false }],
          canWithdraw: false,
          canReduce: false,
          canPay: false,
          payments: []
        }
      ])
    );

    mocks.fetchApprovalProgress.mockImplementation(async (instanceId: string) => ({
      id: instanceId,
      canReturnToPrevious: instanceId === "inst-serial-k1"
    }));

    const root = mk("root");
    // Mount WITHOUT canReturnToPrevious (exactly like FundAccountsPage.vue line 1866!)
    const app = renderer.createApp(FundPrincipalReturnsClient, { accounts: [] });
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // Only K >= 1 rows queried progress (nodeIndex 0 skipped)
    expect(mocks.fetchApprovalProgress).toHaveBeenCalledTimes(2);
    expect(mocks.fetchApprovalProgress).toHaveBeenCalledWith("inst-serial-k1");
    expect(mocks.fetchApprovalProgress).toHaveBeenCalledWith("inst-parallel-k1");
    expect(mocks.fetchApprovalProgress).not.toHaveBeenCalledWith("inst-serial-k0");

    // Exactly ONE "退回上一节点" button rendered (only for serial K >= 1, NOT parallel or K = 0)
    const returnButtons = walk(root).filter(
      (n) => n.tag === "button" && textOf(n).trim() === "退回上一节点"
    );
    expect(returnButtons).toHaveLength(1);

    app.unmount();
  });

  it("runs per-row fetchApprovalProgress non-blockingly with bounded concurrency (<=4) and ignores failed/stale lookups", async () => {
    const apps = Array.from({ length: 6 }, (_, i) => ({
      id: `app-k1-${i + 1}`,
      status: "pending" as const,
      requestedYuan: "1000.0000",
      approvedYuan: null,
      paidYuan: "0.0000",
      revision: 1,
      approvalInstanceId: `inst-k1-${i + 1}`,
      canApprove: true,
      approvalDuties: [{ nodeIndex: 1, roleKeys: ["finance_director"], requiresSelfPassword: false }],
      canWithdraw: false,
      canReduce: false,
      canPay: false,
      payments: []
    }));
    mocks.fetchPrincipalReturns.mockResolvedValue(makePrincipalModel(apps));

    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];
    mocks.fetchApprovalProgress.mockImplementation(
      (instanceId: string) =>
        new Promise((resolve, reject) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          resolvers.push(() => {
            inFlight -= 1;
            if (instanceId === "inst-k1-2") {
              reject(new Error("transient network error"));
            } else {
              resolve({ id: instanceId, canReturnToPrevious: true });
            }
          });
        })
    );

    const root = mk("root");
    const app = renderer.createApp(FundPrincipalReturnsClient, { accounts: [] });
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // Main cards rendered non-blockingly even before progress lookups settle; concurrency capped at 4
    expect(walk(root).filter((n) => n.tag === "button" && textOf(n).includes("同意"))).toHaveLength(6);
    expect(maxInFlight).toBe(4);
    expect(mocks.fetchApprovalProgress).toHaveBeenCalledTimes(4);

    // Drain all bounded workers
    while (resolvers.length > 0) {
      resolvers.shift()!();
      await flush();
    }
    expect(mocks.fetchApprovalProgress).toHaveBeenCalledTimes(6);
    expect(maxInFlight).toBeLessThanOrEqual(4);

    // 5 succeeded with true, 1 failed cleanly (caught -> false)
    const returnButtons = walk(root).filter(
      (n) => n.tag === "button" && textOf(n).trim() === "退回上一节点"
    );
    expect(returnButtons).toHaveLength(5);

    app.unmount();
  });

  it("emits mutated on withdraw, abandon, and reverse so FundPrincipalReturnDetailPage refreshes header & progress panel", async () => {
    const mutatedEvents: unknown[] = [];
    const withdrawableApp = {
      id: "app-1",
      status: "pending" as const,
      requestedYuan: "5000.0000",
      approvedYuan: null,
      paidYuan: "0.0000",
      reason: "归还垫资",
      revision: 1,
      approvalInstanceId: "inst-1",
      canApprove: false,
      approvalDuties: [],
      canWithdraw: true,
      canAbandon: false,
      canReduce: false,
      canPay: false,
      payments: [
        {
          id: "pay-1",
          amountYuan: "1000.0000",
          paidOn: "2026-12-20",
          scopeKey: "company:co-1",
          evidenceReference: "回单-1",
          status: "confirmed" as const,
          canReverse: true,
          currentAccountRegistrationId: "reg-1",
          sourceAllocations: []
        }
      ]
    };

    mocks.fetchPrincipalReturns.mockResolvedValue(makePrincipalModel([withdrawableApp]));
    mocks.runPrincipalReturnCommand.mockResolvedValue({ kind: "recorded" });
    mocks.reversePrincipalReturnPayment.mockResolvedValue({ status: "recorded" });

    const root = mk("root");
    const app = renderer.createApp(
      defineComponent({
        render: () =>
          h(FundPrincipalReturnsClient, {
            applicationId: "app-1",
            canReturnToPrevious: false,
            onMutated: (payload: unknown) => mutatedEvents.push(payload)
          })
      })
    );
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // 1) Withdraw emits mutated
    const withdrawBtn = walk(root).find((n) => n.tag === "button" && textOf(n).includes("撤回申请"))!;
    (withdrawBtn.props.onClick as () => void)();
    await flush();
    const withdrawDialog = walk(root).find((n) => n.tag === "dialog")!;
    (withdrawDialog.props.onConfirm as () => void)();
    await flush();
    expect(mutatedEvents).toContainEqual({
      applicationId: "app-1",
      kind: "act",
      action: "withdraw"
    });

    // 2) Reverse payment emits mutated
    const reverseBtn = walk(root).find((n) => n.tag === "button" && textOf(n).includes("冲销作废"))!;
    (reverseBtn.props.onClick as () => void)();
    await flush();
    const reverseDialog = walk(root).find((n) => n.tag === "dialog" && n.props.header === "冲销作废本金归还实付")!;
    const reasonBox = walk(reverseDialog).find((n) => n.tag === "textarea")!;
    const pwdInput = walk(reverseDialog).find((n) => n.tag === "input" && n.props.type === "password")!;
    (reasonBox.props["onUpdate:modelValue"] as (v: string) => void)("银行退票冲销");
    (pwdInput.props["onUpdate:modelValue"] as (v: string) => void)("secret-pass");
    await flush();
    (reverseDialog.props.onConfirm as () => void)();
    await flush();
    expect(mutatedEvents).toContainEqual({
      applicationId: "app-1",
      kind: "reverse"
    });

    app.unmount();

    // 3) Draft actions (edit_draft, resubmit, abandon) + reduce + pay all emit mutated
    const multiActionEvents: unknown[] = [];
    const draftAndApprovedModel = makePrincipalModel([
      {
        id: "app-draft",
        status: "draft" as const,
        requestedYuan: "5000.0000",
        approvedYuan: null,
        paidYuan: "0.0000",
        reason: "原归还说明",
        revision: 2,
        approvalInstanceId: null,
        canApprove: false,
        approvalDuties: [],
        canWithdraw: false,
        canEditDraft: true,
        canResubmit: true,
        canAbandon: true,
        canReduce: true,
        canPay: true,
        payments: []
      }
    ]);
    mocks.fetchPrincipalReturns.mockResolvedValue(draftAndApprovedModel);
    const companyAccount = {
      scopeKey: "company:co-1",
      kind: "company",
      name: "甲公司对公户",
      active: true,
      currentRegistrationId: "reg-co-1",
      balanceYuan: "50000.0000",
      isPublicCashCustodian: false,
      sources: [{ id: "src-batch-1", sourceName: "自有资金", amountYuan: "50000.0000" }]
    };

    const root2 = mk("root");
    const app2 = renderer.createApp(
      defineComponent({
        render: () =>
          h(FundPrincipalReturnsClient, {
            accounts: [companyAccount as never],
            applicationId: "app-draft",
            canReturnToPrevious: false,
            onMutated: (payload: unknown) => multiActionEvents.push(payload)
          })
      })
    );
    registerTDesignStubs(app2);
    app2.mount(root2);
    await flush();

    // edit_draft via "仅保存草稿"
    const editResubmitBtn = walk(root2).find((n) => n.tag === "button" && textOf(n).includes("编辑草稿 / 重提"))!;
    (editResubmitBtn.props.onClick as () => void)();
    await flush();
    const saveDraftOnlyBtn = walk(root2).find((n) => n.tag === "button" && textOf(n).includes("仅保存草稿"))!;
    (saveDraftOnlyBtn.props.onClick as () => void)();
    await flush();
    expect(multiActionEvents).toContainEqual({
      applicationId: "app-draft",
      kind: "act",
      action: "edit_draft"
    });

    // resubmit via dialog confirm
    (editResubmitBtn.props.onClick as () => void)();
    await flush();
    const resubmitDialog = walk(root2).find((n) => n.tag === "dialog")!;
    (resubmitDialog.props.onConfirm as () => void)();
    await flush();
    expect(multiActionEvents).toContainEqual({
      applicationId: "app-draft",
      kind: "act",
      action: "resubmit"
    });

    // abandon
    const abandonBtn = walk(root2).find((n) => n.tag === "button" && textOf(n).includes("放弃申请"))!;
    (abandonBtn.props.onClick as () => void)();
    await flush();
    const abandonDialog = walk(root2).find((n) => n.tag === "dialog")!;
    (abandonDialog.props.onConfirm as () => void)();
    await flush();
    expect(multiActionEvents).toContainEqual({
      applicationId: "app-draft",
      kind: "act",
      action: "abandon"
    });

    // reduce
    const reduceBtn = walk(root2).find((n) => n.tag === "button" && textOf(n).includes("核减批准金额"))!;
    (reduceBtn.props.onClick as () => void)();
    await flush();
    const reduceDialog = walk(root2).find((n) => n.tag === "dialog")!;
    const reduceAmountInput = walk(reduceDialog).find((n) => n.tag === "input" && n.props.type !== "password")!;
    const reduceNoteBox = walk(reduceDialog).find((n) => n.tag === "textarea")!;
    const reducePwdInput = walk(reduceDialog).find((n) => n.tag === "input" && n.props.type === "password")!;
    (reduceAmountInput.props["onUpdate:modelValue"] as (v: string) => void)("4000");
    (reduceNoteBox.props["onUpdate:modelValue"] as (v: string) => void)("核减原因");
    (reducePwdInput.props["onUpdate:modelValue"] as (v: string) => void)("secret-pass");
    await flush();
    (reduceDialog.props.onConfirm as () => void)();
    await flush();
    expect(multiActionEvents).toContainEqual({
      applicationId: "app-draft",
      kind: "act",
      action: "reduce"
    });

    app2.unmount();
  });

  it("FundPrincipalReturnDetailPage refreshes header status, resets canReturnToPrevious, and bumps progressRefreshKey when FundPrincipalReturns emits mutated", async () => {
    let emitMutated!: (payload: unknown) => void;
    let emitProgressLoaded!: (flow: { canReturnToPrevious?: boolean } | null) => void;

    const childStub = defineComponent({
      props: {
        applicationId: { type: String, default: "" },
        canReturnToPrevious: { type: Boolean, default: false }
      },
      emits: ["mutated"],
      setup(props, { emit }) {
        emitMutated = (payload) => emit("mutated", payload);
        return () =>
          h("fund-principal-returns-stub", {
            applicationId: props.applicationId,
            canReturnToPrevious: props.canReturnToPrevious
          });
      }
    });

    const progressStub = defineComponent({
      props: {
        businessId: { type: String, default: "" },
        refreshKey: { type: String, default: "" }
      },
      emits: ["loaded"],
      setup(props, { emit }) {
        emitProgressLoaded = (flow) => emit("loaded", flow);
        return () =>
          h("approval-progress-stub", {
            businessId: props.businessId,
            refreshKey: props.refreshKey
          });
      }
    });

    const DetailPage = compileFundPrincipalReturnDetailPage(childStub, progressStub);
    mocks.fetchPrincipalReturns
      .mockResolvedValueOnce(
        makePrincipalModel([
          {
            id: "app-1",
            status: "pending",
            requestedYuan: "5000.0000",
            approvedYuan: null,
            paidYuan: "0.0000",
            revision: 1,
            approvalInstanceId: "inst-1",
            canApprove: true,
            approvalDuties: [],
            canWithdraw: true,
            canReduce: false,
            canPay: false,
            payments: []
          }
        ])
      )
      .mockResolvedValueOnce(
        makePrincipalModel([
          {
            id: "app-1",
            status: "draft",
            requestedYuan: "5000.0000",
            approvedYuan: null,
            paidYuan: "0.0000",
            revision: 2,
            approvalInstanceId: null,
            canApprove: false,
            approvalDuties: [],
            canWithdraw: false,
            canReduce: false,
            canPay: false,
            payments: []
          }
        ])
      );

    const root = mk("root");
    const app = renderer.createApp(DetailPage);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const header = () => walk(root).find((n) => n.tag === "detail-header")!;
    const child = () => walk(root).find((n) => n.tag === "fund-principal-returns-stub")!;
    const progress = () => walk(root).find((n) => n.tag === "approval-progress-stub")!;

    expect(header().props.status).toBe("审批中");
    expect(progress().props.refreshKey).toBe("app-1:0");

    emitProgressLoaded({ canReturnToPrevious: true });
    await flush();
    expect(child().props.canReturnToPrevious).toBe(true);

    // Emit non-approval mutation (withdraw) -> header refreshes to 草稿, canReturnToPrevious resets, progressRefreshKey bumps!
    emitMutated({ applicationId: "app-1", kind: "act", action: "withdraw" });
    await flush();

    expect(header().props.status).toBe("草稿");
    expect(child().props.canReturnToPrevious).toBe(false);
    expect(progress().props.refreshKey).toBe("app-1:1");

    app.unmount();
  });

  it("preserves 4-decimal yuan on standalone void dialog, refreshes capability, and emits mutated", async () => {
    const appRow = {
      id: "app-4dp",
      status: "partially_paid" as const,
      requestedYuan: "100.0050",
      approvedYuan: "100.0050",
      paidYuan: "0.0010",
      revision: 3,
      approvalInstanceId: null,
      canApprove: false,
      approvalDuties: [],
      canWithdraw: false,
      canReduce: false,
      canVoidRemaining: true,
      canPay: true,
      payments: []
    };
    const modelBefore = makePrincipalModel([appRow]);
    const modelAfter = makePrincipalModel([
      {
        ...appRow,
        status: "paid",
        approvedYuan: "0.0010",
        revision: 4,
        canVoidRemaining: false,
        canPay: false,
        closedShortAt: "2026-12-29T08:00:00.000Z",
        closedShortReason: "尾差四位小数结清"
      }
    ]);
    mocks.fetchPrincipalReturns
      .mockResolvedValueOnce(modelBefore)
      .mockResolvedValueOnce(modelBefore)
      .mockResolvedValueOnce(modelAfter);
    mocks.actOnPrincipalReturn.mockResolvedValueOnce({
      idempotencyKey: "k-1",
      status: "recorded",
      applicationId: "app-4dp"
    });

    const mutatedEvents: Array<Record<string, unknown>> = [];
    const root = mk("root");
    const app = renderer.createApp(
      defineComponent({
        setup: () => () =>
          h(FundPrincipalReturnsClient, {
            applicationId: "app-4dp",
            onMutated: (payload: Record<string, unknown>) => mutatedEvents.push(payload)
          })
      })
    );
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const voidBtn = walk(root).find(
      (n) => n.tag === "button" && textOf(n).includes("作废剩余未付")
    );
    expect(voidBtn).toBeDefined();
    (voidBtn!.props.onClick as () => void)();
    await flush();

    const dialog = walk(root).find((n) => n.tag === "jg-void-dialog-stub");
    expect(dialog).toBeDefined();
    expect(dialog!.props.approvedYuanText).toBe("100.0050");
    expect(dialog!.props.paidYuanText).toBe("0.0010");
    expect(dialog!.props.remainingYuanText).toBe("100.0040");
    expect(dialog!.props.isZeroPaid).toBe(false);

    (dialog!.props.onConfirm as (p: { reason: string; confirmationPassword: string }) => void)({
      reason: "尾差四位小数结清",
      confirmationPassword: "pwd "
    });
    await flush();

    expect(mocks.actOnPrincipalReturn).toHaveBeenCalledTimes(1);
    expect(mocks.actOnPrincipalReturn.mock.calls[0][1]).toBe("pwd ");
    expect(mutatedEvents).toEqual([
      { applicationId: "app-4dp", kind: "act", action: "reduce" }
    ]);
    app.unmount();
  });
});
