import fs from "node:fs";
import path from "node:path";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, type Component } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PaymentPlanAffiliateCandidate,
  PaymentPlanBalancePreview,
  PaymentPlanItemDetail,
  PaymentPlanOurCompanyCandidate
} from "@jiangkong/shared-domain";
import * as compactViewportMod from "../../composables/useCompactViewport";
import { resolveBusinessRecordRoute } from "../../lib/business-record-route";
import { resolveNavigationPathForWorkItem } from "../../app/navigation-work-item-badges";
import { workItemBusinessTypeLabel } from "../home/home.config";
import {
  approvalBusinessTypeLabels,
  resolveApprovalWorkItemTargetPath
} from "../approval-center/approval-center-view";
import { adminNavigationGroups, webAdminRoutes } from "../../routes/route-records";
import * as jgAmountConfig from "../../components/jg-amount.config";
import * as jgStatusTagConfig from "../../components/jg-status-tag.config";
import { normalizePartyDisplayValue } from "../../components/JgPartyPair.vue";
import * as paymentPlanHelpers from "./payment-plan.helpers";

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
  return node.tag === "text" ? node.text : node.text + node.children.map(textOf).join("");
}

function findByTestId(root: TestNode, testId: string): TestNode | undefined {
  return walk(root).find((node) => node.props["data-testid"] === testId);
}

function hasClass(node: TestNode, className: string): boolean {
  const raw = node.props.class;
  if (typeof raw === "string") return raw.split(/\s+/).includes(className);
  return false;
}

function compileSfc(
  relativeFile: string,
  resolveDep?: (name: string) => unknown
): Component {
  const source = fs.readFileSync(new URL(relativeFile, import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: relativeFile });
  const script = compileScript(descriptor, {
    id: relativeFile.replace(/[^a-zA-Z0-9_-]/g, "_"),
    inlineTemplate: true
  });
  const js = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Component };
  new Function("require", "exports", js)((name: string) => {
    if (name === "vue") return Vue;
    if (resolveDep) return resolveDep(name);
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

const JgBusinessRecordLinkStub = defineComponent({
  name: "JgBusinessRecordLink",
  props: {
    label: { type: String, default: "" },
    businessType: { type: String, default: "" },
    recordId: { type: String, default: "" }
  },
  setup(props) {
    return () =>
      h(
        "jg-record-link-stub",
        { "data-type": props.businessType, "data-id": props.recordId },
        props.label
      );
  }
});

const PaymentPlanBalanceOverviewClient = compileSfc(
  "./components/PaymentPlanBalanceOverview.vue",
  (name) => {
    if (name === "../../../composables/useCompactViewport") return compactViewportMod;
    if (name === "../payment-plan.helpers") return paymentPlanHelpers;
    throw new Error(`Unexpected dep: ${name}`);
  }
);

const PaymentPlanCandidateDialogClient = compileSfc(
  "./components/PaymentPlanCandidateDialog.vue",
  (name) => {
    if (name === "../payment-plan.helpers") return paymentPlanHelpers;
    throw new Error(`Unexpected dep: ${name}`);
  }
);

const JgCopyTextStub = defineComponent({
  name: "JgCopyText",
  setup(_, { slots, attrs }) {
    return () => h("span", attrs, slots.default?.());
  }
});

const JgAmountClient = compileSfc(
  "../../components/JgAmount.vue",
  (name) => {
    if (name === "./jg-amount.config") return jgAmountConfig;
    if (name === "./JgCopyText.vue") return { __esModule: true, default: JgCopyTextStub };
    throw new Error(`Unexpected JgAmount dep: ${name}`);
  }
);

const JgStatusTagClient = compileSfc(
  "../../components/JgStatusTag.vue",
  (name) => {
    if (name === "./jg-status-tag.config") return jgStatusTagConfig;
    throw new Error(`Unexpected JgStatusTag dep: ${name}`);
  }
);

const JgPartyPairClient = compileSfc("../../components/JgPartyPair.vue");

const JgMobileRecordCardClient = compileSfc(
  "../../components/JgMobileRecordCard.vue",
  (name) => {
    if (name === "./JgAmount.vue") return { __esModule: true, default: JgAmountClient };
    if (name === "./JgBusinessRecordLink.vue") {
      return { __esModule: true, default: JgBusinessRecordLinkStub };
    }
    if (name === "./JgPartyPair.vue") {
      return {
        __esModule: true,
        default: JgPartyPairClient,
        normalizePartyDisplayValue
      };
    }
    if (name === "./JgStatusTag.vue") return { __esModule: true, default: JgStatusTagClient };
    throw new Error(`Unexpected JgMobileRecordCard dep: ${name}`);
  }
);

const PaymentPlanMobileItemCardsClient = compileSfc(
  "./components/PaymentPlanMobileItemCards.vue",
  (name) => {
    if (name === "../../../components/JgBusinessRecordLink.vue") {
      return { __esModule: true, default: JgBusinessRecordLinkStub };
    }
    if (name === "../../../components/JgMobileRecordCard.vue") {
      return { __esModule: true, default: JgMobileRecordCardClient };
    }
    if (name === "../payment-plan.helpers") return paymentPlanHelpers;
    throw new Error(`Unexpected dep: ${name}`);
  }
);

const TButtonStub = defineComponent({
  name: "TButton",
  props: {
    disabled: { type: Boolean, default: false }
  },
  emits: ["click"],
  setup(props, { slots, attrs, emit }) {
    return () =>
      h(
        "t-button-stub",
        {
          ...attrs,
          disabled: props.disabled,
          onClick: () => {
            if (!props.disabled) emit("click");
          }
        },
        slots.default?.()
      );
  }
});

const TTagStub = defineComponent({
  name: "TTag",
  setup(_, { slots, attrs }) {
    return () => h("t-tag-stub", attrs, slots.default?.());
  }
});

const TTooltipStub = defineComponent({
  name: "TTooltip",
  setup(_, { slots, attrs }) {
    return () => h("t-tooltip-stub", attrs, slots.default?.());
  }
});

const TAlertStub = defineComponent({
  name: "TAlert",
  props: {
    title: { type: String, default: "" },
    message: { type: String, default: "" },
    theme: { type: String, default: "info" }
  },
  setup(props, { slots, attrs }) {
    return () =>
      h("t-alert-stub", { ...attrs, theme: props.theme }, [
        props.title,
        props.message,
        slots.default?.()
      ]);
  }
});

const TDialogStub = defineComponent({
  name: "TDialog",
  props: {
    visible: { type: Boolean, default: false },
    header: { type: String, default: "" }
  },
  setup(props, { slots, attrs }) {
    return () =>
      props.visible
        ? h("t-dialog-stub", attrs, [props.header, slots.default?.(), slots.footer?.()])
        : null;
  }
});

const TTabsStub = defineComponent({
  name: "TTabs",
  props: { modelValue: { type: String, default: "" } },
  setup(_, { slots, attrs }) {
    return () => h("t-tabs-stub", attrs, slots.default?.());
  }
});

const TTabPanelStub = defineComponent({
  name: "TTabPanel",
  props: { value: { type: String, default: "" }, label: { type: String, default: "" } },
  setup(props) {
    return () => h("t-tab-panel-stub", { value: props.value }, props.label);
  }
});

const TInputStub = defineComponent({
  name: "TInput",
  props: { modelValue: { type: String, default: "" } },
  setup(_, { attrs }) {
    return () => h("t-input-stub", attrs);
  }
});

const TCheckboxStub = defineComponent({
  name: "TCheckbox",
  props: {
    modelValue: { type: Boolean, default: false },
    checked: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false }
  },
  emits: ["update:modelValue", "change"],
  setup(props, { slots, attrs, emit }) {
    return () =>
      h(
        "t-checkbox-stub",
        {
          ...attrs,
          checked: props.checked || props.modelValue,
          disabled: props.disabled,
          onClick: () => {
            if (props.disabled) return;
            const next = !(props.checked || props.modelValue);
            emit("update:modelValue", next);
            emit("change", next);
          }
        },
        slots.default?.()
      );
  }
});

function mountComponent(component: Component, props: Record<string, unknown>) {
  const container = makeNode("root");
  const app = renderer.createApp({
    render: () => h(component, props)
  });
  app.component("t-button", TButtonStub);
  app.component("t-tag", TTagStub);
  app.component("t-tooltip", TTooltipStub);
  app.component("t-alert", TAlertStub);
  app.component("t-dialog", TDialogStub);
  app.component("t-tabs", TTabsStub);
  app.component("t-tab-panel", TTabPanelStub);
  app.component("t-input", TInputStub);
  app.component("t-checkbox", TCheckboxStub);
  app.mount(container);
  return {
    container,
    unmount: () => app.unmount()
  };
}

function stubCompactViewport(isCompact: boolean) {
  compactViewportMod.resetCompactViewportCacheForTests();
  vi.stubGlobal("window", {
    matchMedia: vi.fn((query: string) => ({
      matches: isCompact && query.includes("767px"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  });
}

function readLocalSource(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, relPath), "utf8");
}

const sampleSubtotals = [
  {
    scopeKey: "company:co-1",
    accountName: "建工总公司基本户",
    itemCount: 2,
    plannedAmountCents: "50000"
  },
  {
    scopeKey: "public_cash",
    accountName: "公共现金",
    itemCount: 1,
    plannedAmountCents: "12000"
  }
];

const fullBalancePreview: PaymentPlanBalancePreview = {
  balanceVisibility: "full",
  accountBalances: [
    {
      scopeKey: "company:co-1",
      accountName: "建工总公司基本户",
      kind: "company",
      balanceStatus: "known",
      hasPendingReview: true,
      asOfDate: "2026-12-18",
      currentBalanceCents: "80000",
      existingApprovedPendingCents: "40000",
      otherInApprovalPlansCents: "10000",
      caliberNote: null
    },
    {
      scopeKey: "public_cash",
      accountName: "公共现金",
      kind: "public_cash",
      balanceStatus: "unknown",
      hasPendingReview: false,
      asOfDate: null,
      currentBalanceCents: null,
      existingApprovedPendingCents: "0",
      otherInApprovalPlansCents: "0",
      caliberNote: null
    }
  ],
  affiliateFunds: {
    constructionEnterpriseName: "施工企业甲",
    retainedFundsCents: "60000",
    frozenFundsCents: "10000",
    necessaryExpenseReserveCents: "5000",
    disputedFundsCents: "0",
    existingApprovedPendingCents: "15000",
    otherInApprovalPlansCents: "0",
    isDataIncomplete: true,
    incompleteNotice: "尚有对上收款未补全"
  }
};

describe("PaymentPlanBalanceOverview tiered masking & 375px accordion", () => {
  beforeEach(() => {
    stubCompactViewport(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    compactViewportMod.resetCompactViewportCacheForTests();
  });

  it("renders dual-caliber balances, pending-review tag, unknown '待登记', and outflow/risk money classes for full visibility", () => {
    const { container, unmount } = mountComponent(PaymentPlanBalanceOverviewClient, {
      balancePreview: fullBalancePreview,
      accountSubtotals: sampleSubtotals,
      ourCompanyTotalCents: "62000",
      ourCompanyItemCount: 3,
      affiliateTotalCents: "25000",
      affiliateItemCount: 1,
      hideAffiliateSection: false
    });

    const fullText = textOf(container);
    expect(findByTestId(container, "plan-balance-full-grid")).toBeDefined();
    expect(findByTestId(container, "plan-balance-risk-banner")).toBeDefined();
    expect(textOf(findByTestId(container, "account-pending-review-tag")!)).toContain(
      "存在待复核更正"
    );
    expect(textOf(findByTestId(container, "account-balance-unknown-tag")!)).toContain("待登记");
    expect(fullText).toContain("¥620.00");
    expect(fullText).toContain("¥250.00");
    expect(fullText).toContain("-¥200.00");
    expect(walk(container).some((n) => hasClass(n, "jg-money--outflow"))).toBe(true);
    expect(walk(container).some((n) => hasClass(n, "jg-money--risk"))).toBe(true);
    expect(findByTestId(container, "plan-affiliate-funds-card")).toBeDefined();
    expect(fullText).toContain("资料待补充，仅含已确认口径");
    unmount();
  });

  it("renders ONLY our-company subtotals + affiliate retained funds when balanceVisibility is affiliate_only", () => {
    const { container, unmount } = mountComponent(PaymentPlanBalanceOverviewClient, {
      balancePreview: {
        balanceVisibility: "affiliate_only",
        accountBalances: null,
        affiliateFunds: fullBalancePreview.affiliateFunds
      },
      accountSubtotals: sampleSubtotals,
      ourCompanyTotalCents: "62000",
      ourCompanyItemCount: 3,
      affiliateTotalCents: "25000",
      affiliateItemCount: 1,
      hideAffiliateSection: false
    });

    const fullText = textOf(container);
    expect(findByTestId(container, "plan-balance-full-grid")).toBeUndefined();
    expect(findByTestId(container, "plan-account-subtotals-only")).toBeDefined();
    expect(findByTestId(container, "plan-affiliate-funds-card")).toBeDefined();
    expect(fullText).not.toContain("当前可用余额");
    expect(fullText).not.toContain("口径二");
    unmount();
  });

  it("renders ONLY planned subtotals and zero balance/affiliate boxes when balanceVisibility is hidden", () => {
    const { container, unmount } = mountComponent(PaymentPlanBalanceOverviewClient, {
      balancePreview: {
        balanceVisibility: "hidden",
        accountBalances: null,
        affiliateFunds: null
      },
      accountSubtotals: sampleSubtotals,
      ourCompanyTotalCents: "62000",
      ourCompanyItemCount: 3,
      affiliateTotalCents: "25000",
      affiliateItemCount: 1,
      hideAffiliateSection: false
    });

    const fullText = textOf(container);
    expect(findByTestId(container, "plan-balance-full-grid")).toBeUndefined();
    expect(findByTestId(container, "plan-affiliate-funds-card")).toBeUndefined();
    expect(findByTestId(container, "plan-account-subtotals-only")).toBeDefined();
    expect(fullText).not.toContain("当前可用余额");
    expect(fullText).not.toContain("施工企业账上留存资金");
    unmount();
  });

  it("hides affiliate subtotal & affiliate funds card for self-operated projects", () => {
    const { container, unmount } = mountComponent(PaymentPlanBalanceOverviewClient, {
      balancePreview: fullBalancePreview,
      accountSubtotals: sampleSubtotals,
      ourCompanyTotalCents: "62000",
      ourCompanyItemCount: 3,
      affiliateTotalCents: "0",
      affiliateItemCount: 0,
      hideAffiliateSection: true
    });

    expect(textOf(container)).not.toContain("施工企业付款（表外");
    expect(findByTestId(container, "plan-affiliate-funds-card")).toBeUndefined();
    unmount();
  });

  it("collapses per-account balance details behind accordion on 375px compact mobile viewport and expands on click", async () => {
    stubCompactViewport(true);
    const { container, unmount } = mountComponent(PaymentPlanBalanceOverviewClient, {
      balancePreview: fullBalancePreview,
      accountSubtotals: sampleSubtotals,
      ourCompanyTotalCents: "62000",
      ourCompanyItemCount: 3,
      affiliateTotalCents: "25000",
      affiliateItemCount: 1,
      collapsibleOnMobile: true
    });

    expect(findByTestId(container, "plan-balance-risk-banner")).toBeDefined();
    expect(findByTestId(container, "plan-balance-full-grid")).toBeUndefined();

    const toggleBtn = findByTestId(container, "plan-balance-mobile-toggle");
    expect(toggleBtn).toBeDefined();
    (toggleBtn!.props.onClick as () => void)();
    await nextTick();
    expect(findByTestId(container, "plan-balance-full-grid")).toBeDefined();
    unmount();
  });

  it("shows '待核实' instead of fake ¥0.00 when affiliate projection data is incomplete and retainedFundsCents is null", () => {
    const { container, unmount } = mountComponent(PaymentPlanBalanceOverviewClient, {
      balancePreview: {
        balanceVisibility: "affiliate_only",
        accountBalances: null,
        affiliateFunds: {
          constructionEnterpriseName: "施工企业甲",
          retainedFundsCents: null,
          frozenFundsCents: "0",
          necessaryExpenseReserveCents: "0",
          disputedFundsCents: "0",
          existingApprovedPendingCents: "0",
          otherInApprovalPlansCents: "0",
          isDataIncomplete: true,
          incompleteNotice: "留存及锁死资金暂未读取，待核实"
        }
      },
      accountSubtotals: sampleSubtotals,
      ourCompanyTotalCents: "62000",
      ourCompanyItemCount: 3,
      affiliateTotalCents: "25000",
      affiliateItemCount: 1,
      hideAffiliateSection: false
    });

    const card = findByTestId(container, "plan-affiliate-funds-card")!;
    const cardText = textOf(card);
    expect(cardText).toContain("施工企业冻结 / 项目级预留 / 项目级争议");
    expect(cardText).toContain("待核实");
    expect(cardText).not.toContain("¥0.00 / ¥0.00 / ¥0.00");
    unmount();
  });

  it("P1-B: does not double-deduct live balance or emit red risk alerts for approved fully-settled or voided plans", () => {
    const settledOurItem: PaymentPlanItemDetail = {
      id: "item-paid-1",
      lineNo: 1,
      paymentSubjectType: "our_company",
      sourceType: "signed_settlement",
      contractId: "c-1",
      contractVersionId: "cv-1",
      affiliateContractLedgerId: null,
      affiliateContractFactId: null,
      settlementId: null,
      signedSettlementId: "ss-1",
      affiliateSettlementFactId: null,
      contractTypeKeySnapshot: "material_purchase",
      contractNameSnapshot: "合同A",
      payeeNameSnapshot: "甲供应商",
      plannedPayerAccountScopeKey: "company:co-1",
      plannedPayerAccountNameSnapshot: "建工总公司基本户",
      requestedAmountCents: "50000",
      paymentMatter: null,
      amountCalculationExplanation: null,
      remark: null,
      paymentRequestId: "pr-1",
      paymentRequestCode: "FK-1",
      paymentRequestStatus: "paid",
      paidAmountCents: "50000",
      remainingWithdrawnCents: null,
      remainingVoidedAt: null,
      lastPaymentRequestId: "pr-1",
      maxPayableCents: "0"
    };
    const settledAffItem: PaymentPlanItemDetail = {
      ...settledOurItem,
      id: "item-aff-paid-1",
      paymentSubjectType: "affiliate",
      plannedPayerAccountScopeKey: null,
      plannedPayerAccountNameSnapshot: null,
      requestedAmountCents: "25000",
      paidAmountCents: "25000"
    };

    const settledMount = mountComponent(PaymentPlanBalanceOverviewClient, {
      balancePreview: {
        ...fullBalancePreview,
        accountBalances: [
          {
            ...fullBalancePreview.accountBalances![0],
            hasPendingReview: false,
            currentBalanceCents: "20000",
            existingApprovedPendingCents: "0",
            otherInApprovalPlansCents: "0"
          }
        ]
      },
      accountSubtotals: [sampleSubtotals[0]],
      ourCompanyTotalCents: "50000",
      ourCompanyItemCount: 1,
      affiliateTotalCents: "25000",
      affiliateItemCount: 1,
      planStatus: "approved",
      ourCompanyItems: [settledOurItem],
      affiliateItems: [settledAffItem],
      hideAffiliateSection: false
    });
    expect(findByTestId(settledMount.container, "plan-balance-risk-banner")).toBeUndefined();
    expect(textOf(findByTestId(settledMount.container, "plan-balance-settled-note")!)).toContain(
      "已全部实付或结清"
    );
    expect(textOf(settledMount.container)).not.toContain("-¥300.00");
    settledMount.unmount();

    const voidedMount = mountComponent(PaymentPlanBalanceOverviewClient, {
      balancePreview: {
        ...fullBalancePreview,
        accountBalances: [
          {
            ...fullBalancePreview.accountBalances![0],
            hasPendingReview: false,
            currentBalanceCents: "20000",
            existingApprovedPendingCents: "0",
            otherInApprovalPlansCents: "0"
          }
        ]
      },
      accountSubtotals: [sampleSubtotals[0]],
      ourCompanyTotalCents: "50000",
      ourCompanyItemCount: 1,
      affiliateTotalCents: "25000",
      affiliateItemCount: 1,
      planStatus: "voided",
      hideAffiliateSection: false
    });
    expect(findByTestId(voidedMount.container, "plan-balance-risk-banner")).toBeUndefined();
    expect(textOf(voidedMount.container)).toContain("已作废不扣减");
    voidedMount.unmount();
  });
});

describe("PaymentPlanCandidateDialog batch picker", () => {
  const ourCandidates: PaymentPlanOurCompanyCandidate[] = [
    {
      contractId: "c-1",
      contractVersionId: "cv-1",
      code: "HT-001",
      name: "钢筋采购合同",
      contractTypeKey: "material_purchase",
      payeeName: "甲钢材公司",
      defaultSourceType: "signed_settlement",
      allowedSourceTypes: ["signed_settlement", "contract_advance"],
      defaultPayerAccountScopeKey: "company:co-1",
      contractAmountCents: "500000",
      settledAmountCents: "300000",
      paidAmountCents: "100000",
      inTransitAmountCents: "0",
      maxPayableCents: "200000",
      advance30PercentLimitCents: "150000",
      latestSettlementSummary: { id: "ss-1", code: "JS-001", confirmedAt: "2026-12-10" },
      paymentAgreementText: "按月结算",
      requiresMatterAndExplanation: false,
      ineligibleReason: null
    },
    {
      contractId: "c-zero",
      contractVersionId: "cv-2",
      code: "HT-002",
      name: "零余额合同",
      contractTypeKey: "labor_subcontract",
      payeeName: "乙劳务公司",
      defaultSourceType: "signed_settlement",
      allowedSourceTypes: ["signed_settlement"],
      defaultPayerAccountScopeKey: "company:co-1",
      contractAmountCents: "100000",
      settledAmountCents: "100000",
      paidAmountCents: "100000",
      inTransitAmountCents: "0",
      maxPayableCents: "0",
      advance30PercentLimitCents: null,
      latestSettlementSummary: null,
      paymentAgreementText: null,
      requiresMatterAndExplanation: false,
      ineligibleReason: null
    }
  ];

  const affCandidates: PaymentPlanAffiliateCandidate[] = [
    {
      affiliateContractLedgerId: "aff-1",
      affiliateContractFactId: "aff-fact-1",
      code: "BW-001",
      name: "表外土方合同",
      contractTypeKey: "professional_subcontract",
      payeeName: "丙土方队",
      lockedSourceType: "affiliate_settlement_fact",
      signedSettlementId: null,
      affiliateSettlementFactId: "asf-1",
      contractAmountCents: "300000",
      settledAmountCents: "200000",
      paidAmountCents: "50000",
      inTransitAmountCents: "0",
      maxPayableCents: "150000",
      requiresMatterAndExplanation: false,
      ineligibleReason: null
    }
  ];

  it("filters positive payable contracts by default and selects all eligible positive contracts in one click", async () => {
    const onConfirm = vi.fn();
    const { container, unmount } = mountComponent(PaymentPlanCandidateDialogClient, {
      visible: true,
      ourCompanyCandidates: ourCandidates,
      affiliateCandidates: affCandidates,
      hideAffiliateSection: false,
      onConfirm
    });

    const fullText = textOf(container);
    expect(fullText).toContain("甲钢材公司");
    expect(fullText).not.toContain("乙劳务公司");

    const selectAllBtn = findByTestId(container, "candidate-select-all-positive");
    expect(selectAllBtn).toBeDefined();
    (selectAllBtn!.props.onClick as () => void)();
    await nextTick();

    const confirmBtn = findByTestId(container, "candidate-confirm-btn");
    expect(confirmBtn).toBeDefined();
    (confirmBtn!.props.onClick as () => void)();
    await nextTick();

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith({
      ourCompany: [ourCandidates[0]],
      affiliate: []
    });
    unmount();
  });

  it("hides affiliate tab when hideAffiliateSection is true", () => {
    const { container, unmount } = mountComponent(PaymentPlanCandidateDialogClient, {
      visible: true,
      ourCompanyCandidates: ourCandidates,
      affiliateCandidates: affCandidates,
      hideAffiliateSection: true
    });

    expect(textOf(container)).not.toContain("施工企业合同（表外");
    unmount();
  });

  it("auto-selects affiliate tab when our_company has 0 payable contracts and selects system affiliate contracts keyed by contractId", async () => {
    const sysAffCandidates: PaymentPlanAffiliateCandidate[] = [
      {
        contractSourceKind: "system_contract",
        candidateKey: "contract:c-aff-1",
        contractId: "c-aff-1",
        contractVersionId: "cv-aff-1",
        settlementId: "s-open-1",
        affiliateContractLedgerId: null,
        affiliateContractFactId: null,
        code: "HT-2026-008",
        name: "草海二标商混合同",
        contractTypeKey: "material_purchase",
        payeeName: "滇中商混公司",
        lockedSourceType: "settlement",
        signedSettlementId: null,
        affiliateSettlementFactId: null,
        contractAmountCents: "20000000",
        settledAmountCents: "16320000",
        paidAmountCents: "0",
        inTransitAmountCents: "0",
        maxPayableCents: "16320000",
        isUncapped: false,
        requiresMatterAndExplanation: false,
        ineligibleReason: null
      },
      {
        contractSourceKind: "system_contract",
        candidateKey: "contract:c-aff-2",
        contractId: "c-aff-2",
        contractVersionId: "cv-aff-2",
        settlementId: null,
        affiliateContractLedgerId: null,
        affiliateContractFactId: null,
        code: "HT-2026-012",
        name: "草海二标不限额框架合同",
        contractTypeKey: "labor_subcontract",
        payeeName: "昆明劳务班组",
        lockedSourceType: "contract_due",
        signedSettlementId: null,
        affiliateSettlementFactId: null,
        contractAmountCents: "0",
        settledAmountCents: "0",
        paidAmountCents: "0",
        inTransitAmountCents: "0",
        maxPayableCents: "0",
        isUncapped: true,
        requiresMatterAndExplanation: true,
        ineligibleReason: null
      }
    ];
    const onConfirm = vi.fn();
    const { container, unmount } = mountComponent(PaymentPlanCandidateDialogClient, {
      visible: true,
      ourCompanyCandidates: [],
      affiliateCandidates: sysAffCandidates,
      hideAffiliateSection: false,
      onConfirm
    });

    const fullText = textOf(container);
    expect(fullText).toContain("滇中商混公司");
    expect(fullText).toContain("昆明劳务班组");
    expect(fullText).toContain("不限总额");

    const selectAllBtn = findByTestId(container, "candidate-select-all-positive");
    expect(selectAllBtn).toBeDefined();
    (selectAllBtn!.props.onClick as () => void)();
    await nextTick();

    const confirmBtn = findByTestId(container, "candidate-confirm-btn");
    expect(confirmBtn).toBeDefined();
    (confirmBtn!.props.onClick as () => void)();
    await nextTick();

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith({
      ourCompany: [],
      affiliate: sysAffCandidates
    });
    unmount();
  });

  it("matches legacy other + direct_payment candidates when searching by 直接付款合同", async () => {
    const legacyDirectOur: PaymentPlanOurCompanyCandidate = {
      ...ourCandidates[0],
      contractId: "c-legacy-direct",
      contractVersionId: "cv-legacy-direct",
      code: "HT-LEG-DIRECT",
      name: "技术服务协议",
      contractTypeKey: "other",
      settlementMode: "direct_payment",
      payeeName: "智联技术服务部",
      defaultSourceType: "contract_due",
      allowedSourceTypes: ["contract_due"]
    };

    const { container, unmount } = mountComponent(PaymentPlanCandidateDialogClient, {
      visible: true,
      ourCompanyCandidates: [ourCandidates[0], legacyDirectOur],
      affiliateCandidates: [],
      hideAffiliateSection: true
    });

    const searchInput = walk(container).find((node) => node.tag === "t-input-stub");
    expect(searchInput).toBeDefined();
    (searchInput!.props["onUpdate:modelValue"] as (v: string) => void)("直接付款合同");
    await nextTick();

    const filteredText = textOf(container);
    expect(filteredText).toContain("智联技术服务部");
    expect(filteredText).not.toContain("甲钢材公司");
    unmount();
  });
});

describe("PaymentPlanMobileItemCards compact 3-layer mobile experience", () => {
  const sampleItem: PaymentPlanItemDetail = {
    id: "item-1",
    lineNo: 1,
    paymentSubjectType: "our_company",
    sourceType: "contract_advance",
    contractId: "c-1",
    contractVersionId: "cv-1",
    affiliateContractLedgerId: null,
    affiliateContractFactId: null,
    settlementId: "s-1",
    signedSettlementId: null,
    affiliateSettlementFactId: null,
    contractTypeKeySnapshot: "material_purchase",
    contractNameSnapshot: "钢筋供货主合同",
    payeeNameSnapshot: "华东钢材有限公司",
    plannedPayerAccountScopeKey: "company:co-1",
    plannedPayerAccountNameSnapshot: "建工总公司基本户",
    requestedAmountCents: "120000",
    paymentMatter: "进场钢筋预付款",
    amountCalculationExplanation: "按合同约定首付 20%",
    remark: "本周急付",
    paymentRequestId: "pr-1",
    paymentRequestCode: "FK-20261218-001",
    paymentRequestStatus: "approved_pending_payment",
    paidAmountCents: "0",
    remainingWithdrawnCents: null,
    lastPaymentRequestId: null,
    maxPayableCents: "200000"
  };

  it("renders 3-layer mobile card and expands basis/attachment links on tap", async () => {
    const { container, unmount } = mountComponent(PaymentPlanMobileItemCardsClient, {
      items: [sampleItem],
      subjectType: "our_company",
      projectId: "proj-1"
    });

    expect(textOf(container)).toContain("华东钢材有限公司");
    expect(textOf(container)).toContain("¥1,200.00");
    expect(textOf(container)).toContain("建工总公司基本户");
    expect(findByTestId(container, "plan-mobile-card-details")).toBeUndefined();

    const expandBtn = findByTestId(container, "plan-mobile-card-expand-btn");
    expect(expandBtn).toBeDefined();
    (expandBtn!.props.onClick as () => void)();
    await nextTick();

    const details = findByTestId(container, "plan-mobile-card-details");
    expect(details).toBeDefined();
    const detailsText = textOf(details!);
    expect(detailsText).toContain("进场钢筋预付款");
    expect(detailsText).toContain("按合同约定首付 20%");
    expect(detailsText).toContain("查看原合同与附件");
    expect(detailsText).toContain("FK-20261218-001");
    expect(walk(container).some((n) => hasClass(n, "jg-mobile-record-card"))).toBe(true);
    expect(walk(container).some((n) => hasClass(n, "jg-amount--size-summary"))).toBe(true);
    unmount();
  });

  it("eliminates 11px mini labels and highlights over-max-payable cards via JgMobileRecordCard risk state", () => {
    const mobileSource = readLocalSource("./components/PaymentPlanMobileItemCards.vue");
    expect(mobileSource).toContain("<JgMobileRecordCard");
    expect(mobileSource).not.toContain("--jg-font-size-mini");

    const riskItem: PaymentPlanItemDetail = {
      ...sampleItem,
      id: "item-risk",
      requestedAmountCents: "300000",
      maxPayableCents: "200000"
    };
    const { container, unmount } = mountComponent(PaymentPlanMobileItemCardsClient, {
      items: [riskItem],
      subjectType: "our_company",
      projectId: "proj-1"
    });

    expect(walk(container).some((n) => hasClass(n, "jg-mobile-record-card--risk"))).toBe(true);
    expect(walk(container).some((n) => hasClass(n, "jg-amount--risk"))).toBe(true);
    expect(textOf(container)).toContain("本次申请金额高于当前实时可付余额");
    unmount();
  });

  it("P1-A & P1-B: does not flag paid or #1009 short-closed mobile item cards as risk and renders full child payment status labels", () => {
    const settledItems: PaymentPlanItemDetail[] = [
      {
        ...sampleItem,
        id: "item-paid",
        paymentRequestStatus: "paid",
        paidAmountCents: "120000",
        maxPayableCents: "0"
      },
      {
        ...sampleItem,
        id: "item-short-closed",
        paymentRequestStatus: "partially_paid",
        paidAmountCents: "80000",
        remainingWithdrawnCents: "40000",
        remainingVoidedAt: "2026-12-28T00:00:00.000Z",
        maxPayableCents: "0"
      },
      {
        ...sampleItem,
        id: "item-abandoned",
        paymentRequestStatus: "abandoned",
        paidAmountCents: "0",
        maxPayableCents: "0"
      }
    ];
    const { container, unmount } = mountComponent(PaymentPlanMobileItemCardsClient, {
      items: settledItems,
      subjectType: "our_company",
      projectId: "proj-1",
      planStatus: "approved"
    });

    const fullText = textOf(container);
    expect(walk(container).some((n) => hasClass(n, "jg-mobile-record-card--risk"))).toBe(false);
    expect(fullText).not.toContain("本次申请金额高于当前实时可付余额");
    expect(fullText).toContain("已付清");
    expect(fullText).toContain("已按实结清（余款已作废）");
    expect(fullText).toContain("已放弃");
    unmount();
  });
});

describe("Project fund plan routes, navigation, approval center, and cashier source tags", () => {
  it("registers navigation entry, routes, business-record-route, home/approval labels, and badge mapping", () => {
    const financeGroup = adminNavigationGroups.find((g) => g.label === "资金与财务");
    expect(financeGroup?.items).toContainEqual({
      label: "项目资金计划",
      path: "/项目资金计划",
      access: "project_fund_plan"
    });

    const shellChildren = webAdminRoutes.find((r) => r.path === "/")?.children ?? [];
    expect(shellChildren.some((r) => r.path === "项目资金计划")).toBe(true);
    expect(shellChildren.some((r) => r.path === "项目资金计划/新建")).toBe(true);
    expect(shellChildren.some((r) => r.path === "项目资金计划/:planId/编辑")).toBe(true);
    expect(shellChildren.some((r) => r.path === "项目资金计划/:planId")).toBe(true);

    expect(resolveBusinessRecordRoute("project_fund_plan", "plan-42")).toBe(
      "/项目资金计划/plan-42"
    );
    expect(
      resolveApprovalWorkItemTargetPath({
        targetPath: "",
        businessType: "project_fund_plan",
        businessId: "plan-42"
      })
    ).toBe("/项目资金计划/plan-42");
    expect(approvalBusinessTypeLabels.project_fund_plan).toBe("项目资金计划审批");
    expect(
      workItemBusinessTypeLabel({
        type: "approval",
        businessType: "project_fund_plan",
        targetPath: "/项目资金计划/plan-42"
      })
    ).toBe("项目资金计划审批");
    expect(
      resolveNavigationPathForWorkItem({
        type: "approval",
        businessType: "project_fund_plan",
        targetPath: "/项目资金计划/plan-42"
      })
    ).toBe("/项目资金计划");
  });

  it("enforces zero <t-drawer>, server-driven capabilities, and cashier source tags across pages", () => {
    const listSrc = readLocalSource("./PaymentPlanListPage.vue");
    const formSrc = readLocalSource("./PaymentPlanFormPage.vue");
    const detailSrc = readLocalSource("./PaymentPlanDetailPage.vue");
    const fundsSrc = readLocalSource("../funds/FundsWorkbenchPage.vue");
    const paymentWorkbenchListSrc = readLocalSource("../payments/PaymentWorkbenchListPage.vue");
    const paymentDetailSrc = readLocalSource("../payments/PaymentDetailPage.vue");

    for (const src of [listSrc, formSrc, detailSrc]) {
      expect(src).not.toContain("<t-drawer");
      expect(src).not.toContain("fetch(");
    }

    expect(listSrc).toContain("fetchPaymentPlanCreateCapability");
    expect(formSrc).toContain('formKey: "project_fund_plan"');
    expect(formSrc).toContain('form-key="project_fund_plan"');
    expect(detailSrc).toContain("detail.value?.availableActions");
    expect(detailSrc).toContain("JgMobileStickyActionBar");
    expect(detailSrc).toContain("JgInlineApprovalPanel");
    expect(detailSrc).toContain("detail.requiresSelfPassword");

    expect(fundsSrc).toContain("来自资金计划：");
    expect(fundsSrc).toContain("原计划拟出款账户（参考）");
    expect(fundsSrc).toContain("打包报批不等于必须合并打款");
    expect(paymentWorkbenchListSrc).toContain("来自资金计划：");
    expect(paymentDetailSrc).toContain("来自资金计划：");
    expect(paymentDetailSrc).toContain("downloadParentPlanApprovalPdf");
    expect(paymentDetailSrc).toContain("查看父计划审批单 PDF");

    // 3 prominent business entry points
    const paymentWorkbenchSrc = readLocalSource("../payments/PaymentWorkbenchPage.vue");
    const projectOperatingSrc = readLocalSource("../projects/ProjectOperatingOverviewPage.vue");
    expect(paymentWorkbenchSrc).toContain("打包报批：项目资金计划");
    expect(paymentWorkbenchListSrc).toContain("项目资金计划");
    expect(projectOperatingSrc).toContain("发起资金计划");

    // Wave 2: edit mode unlocks projectId with TDesign confirmation dialog & detail withdraw uses optional-reason dialog (no password)
    expect(formSrc).not.toContain(':disabled="isEditMode || loading"');
    expect(formSrc).toContain('data-testid="plan-project-switch-dialog"');
    expect(formSrc).toContain(
      "切换项目将自动清空原项目下的资金计划明细并重新拉取目标项目可付合同，确认切换？"
    );
    expect(formSrc).toContain("projectId: projectId.value");
    expect(detailSrc).toContain('data-testid="plan-detail-withdraw-dialog"');
    expect(detailSrc).toContain("原因选填，免密码");

    // P1-B: gate edit links & edit page on availableActions.canEdit and refresh maxPayable on sourceType switch
    expect(listSrc).toContain("canEditPlanRow(row)");
    expect(listSrc).toContain("row.availableActions?.canEdit");
    expect(formSrc).toContain("!detail.availableActions?.canEdit");
    expect(formSrc).toContain("resolveOurCompanyLineMaxPayableCents(matched ?? line, nextSource)");
    expect(detailSrc).toContain(':plan-status="plan.status"');
    expect(detailSrc).toContain(':our-company-items="detail.ourCompanyItems"');
    expect(detailSrc).toContain(':affiliate-items="detail.affiliateItems"');
  });
});
