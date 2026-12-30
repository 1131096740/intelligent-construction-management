/* eslint-disable vue/one-component-per-file */
import { createSSRApp, defineComponent, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContractDetailResponse } from "../../api/contract-detail.api";
import type { ExternalContractApplicationDetail } from "../../api/external-contract-application.api";
import ContractDetailPage from "./ContractDetailPage.vue";
import ContractSignedArchiveSection from "./ContractSignedArchiveSection.vue";
import ContractSignedArchiveDualReviewSection from "./ContractSignedArchiveDualReviewSection.vue";
import ExternalContractDetailPage from "./ExternalContractDetailPage.vue";

const runtime = vi.hoisted(() => ({
  route: { params: { contractId: "HT-HB-001", applicationId: "ext-hb-1" }, query: {} },
  push: vi.fn(),
  detail: vi.fn(),
  extDetail: vi.fn(),
  apiFetch: vi.fn()
}));

vi.mock("vue-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  useRouter: () => ({ push: runtime.push })
}));
vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({ user: { id: "director-1", roleKeys: ["contract_director"] } })
}));
vi.mock("../../api/core-flow-read.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/core-flow-read.api")>()),
  fetchContractDetail: runtime.detail
}));
vi.mock("../../api/external-contract-application.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/external-contract-application.api")>()),
  getExternalContractApplicationDetail: runtime.extDetail
}));
vi.mock("../../api/api-fetch", () => ({ apiFetch: runtime.apiFetch }));
vi.mock("./SignedContractChanges.vue", () => ({ default: { render: () => null } }));
vi.mock("./EffectiveContractTaxFacts.vue", () => ({ default: { render: () => null } }));
vi.mock("./ContractWorkCompletionSection.vue", () => ({ default: { render: () => null } }));
vi.mock("../../components/ApprovalProgressPanel.vue", () => ({
  default: defineComponent({ render: () => h("div") })
}));
vi.mock("../../components/ApprovalRejectionBanner.vue", () => ({
  default: defineComponent({ render: () => h("div") })
}));
vi.mock("../../components/MultiDutySmsStatusPanel.vue", () => ({
  default: defineComponent({ render: () => h("div") })
}));
vi.mock("../../components/JgApprovalRiskSummaryCard.vue", () => ({
  default: defineComponent({ render: () => h("div") })
}));
vi.mock("../../components/JgContractDiffView.vue", () => ({
  default: defineComponent({ render: () => h("div") })
}));

function registerTDesignStubs(app: ReturnType<typeof createSSRApp>) {
  app.component(
    "TTag",
    defineComponent({
      props: { theme: String, variant: String },
      setup(props, { slots }) {
        return () =>
          h("span", { "data-t-tag": "1", "data-theme": props.theme, "data-variant": props.variant }, slots.default?.());
      }
    })
  );
  app.component(
    "TDialog",
    defineComponent({
      props: { header: String, visible: Boolean },
      setup(props, { slots }) {
        return () => h("div", { "data-t-dialog": props.header }, slots.default?.());
      }
    })
  );
  app.component(
    "TDescriptions",
    defineComponent({ setup(_, { slots }) { return () => h("dl", slots.default?.()); } })
  );
  app.component(
    "TDescriptionsItem",
    defineComponent({
      props: { label: String },
      setup(props, { slots }) {
        return () => h("div", [h("dt", props.label), h("dd", slots.default?.())]);
      }
    })
  );
  for (const name of [
    "TAlert",
    "TButton",
    "TCard",
    "TCheckbox",
    "TDatePicker",
    "TEmpty",
    "TForm",
    "TFormItem",
    "TInput",
    "TLink",
    "TLoading",
    "TRadioButton",
    "TRadioGroup",
    "TSelect",
    "TSkeleton",
    "TSpace",
    "TTable",
    "TTabPanel",
    "TTabs",
    "TTextarea",
    "TTooltip",
    "TUpload"
  ]) {
    app.component(
      name,
      defineComponent({
        setup(_, { slots }) {
          return () => h("div", [slots.default?.(), slots.operation?.()]);
        }
      })
    );
  }
}

function makeContractDetail(
  contractTypeKey: "other" | "general_direct_payment",
  contractRelationship: "in_ledger" | "upward" = "in_ledger"
): ContractDetailResponse {
  return {
    id: "HT-HB-001",
    contractId: "con-hb-001",
    contractVersionId: "ver-hb-001",
    title: "HT-HB-001 · 咨询服务协议",
    meta: [
      { label: "当前状态", value: "审批中" },
      { label: "当前版本", value: "合同 v1" }
    ],
    changeVersions: [
      {
        versionNo: 1,
        changeType: "original",
        status: "in_approval",
        amountCents: "5000000",
        changeReason: null,
        changeDirection: null,
        changeAmountCents: null,
        approvalRoute: ["chairman_or_general_manager"],
        archiveEffect: null
      }
    ],
    baseInfo: [
      { label: "合同编号", value: "HT-HB-001" },
      { label: "项目", value: "示范项目" }
    ],
    effectivenessSteps: [],
    paymentTermStages: [],
    settlementBlockMessage: "",
    settlementPayment: { summary: [], settlementRows: [], paymentRows: [], calculationNote: "" },
    archiveFiles: [],
    approvalTimeline: [],
    disabledReasons: [],
    chainLinks: [],
    availableActions: [],
    availableActionKeys: [],
    reviewApprovalContext: null,
    withdrawApprovalContext: null,
    primaryAction: null,
    documentContentRevision: null,
    documentContentFingerprint: null,
    simpleForm: {
      contractName: "咨询服务协议",
      contractNo: "HT-HB-001",
      contractTypeKey,
      contractRelationship,
      partyA: { name: "甲方建设" },
      partyB: { name: "乙方咨询" },
      amountYuan: 50000,
      taxRatePercent: "6",
      invoiceType: "增值税专用发票",
      pricingMode: "tax_inclusive",
      signDate: "2026-12-30",
      startDate: "2026-12-30",
      endDate: "2027-06-30",
      deliveryLocation: "项目现场",
      qualityRequirement: "按协议验收",
      settlementMethod: "按节点验收后结算",
      paymentTermsText: "验收后 15 日付款",
      extraClausesText: ""
    }
  };
}

async function renderContractDetailPage(data: ContractDetailResponse) {
  runtime.detail.mockResolvedValue(data);
  const page = ContractDetailPage as unknown as Component & {
    setup: (props: object, ctx: object) => { reloadContractDetail: () => Promise<boolean> };
  };
  const app = createSSRApp({
    ...page,
    async setup(props: object, ctx: object) {
      const bindings = page.setup(props, ctx);
      await bindings.reloadContractDetail();
      return bindings;
    }
  } as Component);
  registerTDesignStubs(app);
  return renderToString(app);
}

describe("Handfeel B dual badges on contract detail, archive dialogs, and external detail", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("renders dual badges and renamed 合同约定结算条款 + 系统结算口径 for other and general_direct_payment contracts", async () => {
    const otherHtml = await renderContractDetailPage(makeContractDetail("other", "in_ledger"));
    expect(otherHtml).toContain("其他合同");
    expect(otherHtml).toContain("需先结算后付款");
    expect(otherHtml).toContain("系统结算口径");
    expect(otherHtml).toContain("合同约定结算条款");
    expect(otherHtml).toContain("按节点验收后结算");
    expect(otherHtml).not.toContain("<dt>结算方式</dt>");

    const directHtml = await renderContractDetailPage(
      makeContractDetail("general_direct_payment", "in_ledger")
    );
    expect(directHtml).toContain("其他合同");
    expect(directHtml).toContain("免结算·按合同直付");
    expect(directHtml).toContain("系统结算口径");
    expect(directHtml).toContain("合同约定结算条款");

    const upwardHtml = await renderContractDetailPage(makeContractDetail("other", "upward"));
    expect(upwardHtml).toContain("其他合同");
    expect(upwardHtml).toContain("对上结算");

    // Historical `other + direct_payment` contract respects DB truth settlementMode even when simpleForm says `other`
    const legacyDirectHtml = await renderContractDetailPage({
      ...makeContractDetail("other", "in_ledger"),
      contractTypeKey: "other",
      settlementMode: "direct_payment"
    });
    expect(legacyDirectHtml).toContain("其他合同");
    expect(legacyDirectHtml).toContain("免结算·按合同直付");
    expect(legacyDirectHtml).not.toContain("需先结算后付款");
  });

  it("mounts EffectiveContractTypeCorrection and directPaymentCostReminder on ContractDetailPage", async () => {
    const effectiveDetail: ContractDetailResponse = {
      ...makeContractDetail("other", "in_ledger"),
      contractTypeKey: "other",
      settlementMode: "direct_payment",
      meta: [
        { label: "当前状态", value: "已生效" },
        { label: "当前版本", value: "合同 v1" }
      ],
      typeCorrectionContext: {
        canCorrect: true,
        currentContractTypeKey: "general_direct_payment",
        targetContractTypeKey: "other",
        currentSettlementMode: "direct_payment",
        targetSettlementMode: "settlement_required",
        blockedReason: null
      },
      directPaymentCostReminder: {
        paidCents: "300000",
        confirmedWorkCompletionCents: "100000",
        unconfirmedPaidCents: "200000",
        canRegisterWorkCompletion: true,
        message: "已实付 ¥3,000.00，已确认履约成本 ¥1,000.00，尚有 ¥2,000.00 未确认成本。"
      }
    };

    const html = await renderContractDetailPage(effectiveDetail);
    expect(html).toContain("纠偏合同结算口径");
    expect(html).toContain("已实付 ¥3,000.00");
    expect(html).toContain("已确认成本 ¥1,000.00");
    expect(html).toContain("未确认成本 ¥2,000.00");
    expect(html).toContain("前往履约登记与确认");

    // When canRegisterWorkCompletion is false, alert still renders without action button
    const noActionHtml = await renderContractDetailPage({
      ...effectiveDetail,
      typeCorrectionContext: null,
      directPaymentCostReminder: {
        ...effectiveDetail.directPaymentCostReminder!,
        canRegisterWorkCompletion: false
      }
    });
    expect(noActionHtml).not.toContain("纠偏合同结算口径");
    expect(noActionHtml).toContain("未确认成本 ¥2,000.00");
    expect(noActionHtml).not.toContain("前往履约登记与确认");

    // When unconfirmedPaidCents is "0", reminder alert does not render
    const zeroReminderHtml = await renderContractDetailPage({
      ...effectiveDetail,
      directPaymentCostReminder: {
        paidCents: "300000",
        confirmedWorkCompletionCents: "300000",
        unconfirmedPaidCents: "0",
        canRegisterWorkCompletion: true,
        message: "已全部确认"
      }
    });
    expect(zeroReminderHtml).not.toContain("前往履约登记与确认");
    expect(zeroReminderHtml).not.toContain("未确认成本");

    // Calling scrollToWorkCompletionSection switches activeTab to overview
    runtime.detail.mockResolvedValue(effectiveDetail);
    const page = ContractDetailPage as unknown as Component & {
      setup: (props: object, ctx: object) => {
        activeTab: { value: string };
        reloadContractDetail: () => Promise<boolean>;
        scrollToWorkCompletionSection: () => Promise<void>;
      };
    };
    const scrollIntoView = vi.fn();
    const focus = vi.fn();
    const prevDoc = globalThis.document;
    vi.stubGlobal("document", {
      getElementById: (id: string) =>
        id === "contract-work-completion-anchor" ? { scrollIntoView, focus } : null
    });
    try {
      const app = createSSRApp({
        ...page,
        async setup(props: object, ctx: object) {
          const bindings = page.setup(props, ctx);
          await bindings.reloadContractDetail();
          bindings.activeTab.value = "funds";
          await bindings.scrollToWorkCompletionSection();
          expect(bindings.activeTab.value).toBe("overview");
          return bindings;
        }
      } as Component);
      registerTDesignStubs(app);
      await renderToString(app);
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    } finally {
      vi.stubGlobal("document", prevDoc);
    }
  });

  it("echoes contract type and settlement mode badge in ContractSignedArchiveSection & ContractSignedArchiveDualReviewSection dialogs", async () => {
    const baseV2Detail = {
      ...makeContractDetail("general_direct_payment", "in_ledger"),
      v2Lifecycle: {
        status: "ready" as const,
        protocolVersion: 2 as const,
        source: "generated_approval" as const,
        scope: "inside_original" as const,
        state: "pending_archive" as const,
        webWriteReleased: true,
        actorUserId: "director-1",
        contractVersionId: "ver-hb-001",
        approvalInstanceId: "ai-1",
        sealTaskId: "st-1",
        documentContentRevision: 1,
        documentContentFingerprint: "a".repeat(64),
        approvalSource: { status: "references_ready" as const },
        sealAction: { key: "confirm_seal_v2" as const, eligible: false, enabled: false, reason: "" },
        archiveAction: { key: "archive_signed_v2" as const, eligible: true, enabled: true, reason: "" },
        submitArchiveAction: { key: "submit_signed_archive_v2" as const, eligible: true, enabled: true, reason: "" },
        confirmArchiveAction: { key: "confirm_signed_archive_v2" as const, eligible: true, enabled: true, reason: "" }
      }
    };

    const directApp = createSSRApp({
      render: () =>
        h(ContractSignedArchiveSection, {
          detail: baseV2Detail as never,
          actorUserId: "director-1",
          routeContractId: "HT-HB-001",
          externalBusy: false,
          contractCategoryLabel: "其他合同",
          settlementBadge: { label: "免结算·按合同直付", tone: "warning" }
        })
    });
    registerTDesignStubs(directApp);
    const directHtml = await renderToString(directApp);
    expect(directHtml).toContain('data-testid="archive-contract-mode-strip"');
    expect(directHtml).toContain("合同归档口径核对");
    expect(directHtml).toContain("其他合同");
    expect(directHtml).toContain("免结算·按合同直付");

    const dualApp = createSSRApp({
      render: () =>
        h(ContractSignedArchiveDualReviewSection, {
          detail: baseV2Detail as never,
          actorUserId: "director-1",
          contractId: "HT-HB-001",
          externalBusy: false,
          contractCategoryLabel: "其他合同",
          settlementBadge: { label: "需先结算后付款", tone: "primary" }
        })
    });
    registerTDesignStubs(dualApp);
    const dualHtml = await renderToString(dualApp);
    expect(dualHtml).toContain('data-testid="dual-archive-submit-mode-strip"');
    expect(dualHtml).toContain('data-testid="dual-archive-confirm-mode-strip"');
    expect(dualHtml).toContain("其他合同");
    expect(dualHtml).toContain("需先结算后付款");
  });

  it("renders dual badges in ExternalContractDetailPage descriptions and archive dialogs", async () => {
    const extData: ExternalContractApplicationDetail = {
      id: "ext-hb-1",
      applicationCode: "BW-2026-HB1",
      paperContractNumber: null,
      applicationType: "outside",
      project: { id: "p-1", name: "示范项目", code: "XM-01", isActive: true },
      contractTypeKey: "general_direct_payment",
      contractName: "表外咨询服务协议",
      affiliateAssignmentId: "aff-1",
      affiliateNameSnapshot: "华筑建工",
      affiliateCreditCodeSnapshot: null,
      counterpartyName: "咨询顾问公司",
      counterpartyVersionId: null,
      counterpartyContactName: null,
      counterpartyContactPhone: null,
      counterpartyBankName: null,
      counterpartyBankAccountName: null,
      counterpartyBankAccountNo: null,
      companyEntityId: null,
      companyEntityNameSnapshot: null,
      companyEntityCreditCodeSnapshot: null,
      amountNature: "fixed",
      amountCents: "15000000",
      taxRateBps: 600,
      summary: "表外咨询服务",
      paymentTermsSummary: "按季度支付",
      advanceAllowed: false,
      advanceLimitCents: null,
      advanceTermsSummary: null,
      status: "seal_approved_pending_archive",
      applicantUserId: "u-1",
      applicantName: "张工",
      applicantRoleKey: "contract_staff",
      submittedAt: "2026-12-30T00:00:00Z",
      approvedAt: "2026-12-30T01:00:00Z",
      sealConfirmedByUserId: null,
      sealConfirmedByName: null,
      sealConfirmedAt: null,
      sealComment: null,
      signedAt: null,
      archiveUploadedByUserId: null,
      archiveUploadedByName: null,
      archiveUploadedAt: null,
      archiveConfirmedByUserId: null,
      archiveConfirmedByName: null,
      archiveConfirmedAt: null,
      archiveSelfConfirmed: false,
      archiveSelfConfirmReason: null,
      materializedAffiliateFactId: null,
      materializedAffiliateCompanyContractId: null,
      draftFiles: [],
      signedFiles: [],
      approvalInstance: null,
      ownerContractRisk: {
        status: "clear",
        ownerContractAmountCents: "50000000",
        downstreamContractAmountCents: "15000000",
        excessAmountCents: "0",
        requiresExplicitConfirmation: false,
        message: "风险正常"
      },
      reviewContext: {
        canReview: false,
        isLastApprovalNode: false,
        isSelfReview: false,
        isParallel: false,
        pendingDuties: []
      },
      availableActions: ["upload_signed_archive", "confirm_archive"],
      createdAt: "2026-12-30T00:00:00Z",
      updatedAt: "2026-12-30T01:00:00Z"
    };

    runtime.extDetail.mockResolvedValue(extData);
    const page = ExternalContractDetailPage as unknown as Component & {
      setup: (props: object, ctx: object) => { loadDetail?: () => Promise<void>; detail?: { value: unknown } };
    };
    const app = createSSRApp({
      ...page,
      async setup(props: object, ctx: object) {
        const bindings = page.setup(props, ctx);
        if (bindings.loadDetail) {
          await bindings.loadDetail();
        }
        return bindings;
      }
    } as Component);
    registerTDesignStubs(app);
    const html = await renderToString(app);
    expect(html).toContain('data-testid="ext-detail-contract-type-badges"');
    expect(html).toContain('data-testid="ext-archive-upload-mode-strip"');
    expect(html).toContain('data-testid="ext-archive-confirm-mode-strip"');
    expect(html).toContain("其他合同");
    expect(html).toContain("免结算·按合同直付");
  });
});
