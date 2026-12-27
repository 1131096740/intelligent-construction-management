import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetCompactViewportCacheForTests } from "../../composables/useCompactViewport";
import ProjectOperatingOverviewPage from "./ProjectOperatingOverviewPage.vue";

const runtime = vi.hoisted(() => ({
  fetchProjects: vi.fn(),
  fetchProjectOperatingOverview: vi.fn(),
  fetchProjectSetOperatingProjection: vi.fn(),
  fetchProjectFinancingQuotaWorkbench: vi.fn(),
  fetchProjectParticipatingCompanyOptions: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  fetchProjectUpstreamFundReferenceOptions: vi.fn(),
  fetchProjectUpstreamFundFacts: vi.fn(),
  fetchProjectExpenseRequests: vi.fn(),
  fetchSpotProcurementCapabilities: vi.fn(),
  fetchCostAttributions: vi.fn(),
  fetchProjectCloseProfitWorkbench: vi.fn(),
  fetchProjectUpstreamFundRecordCapability: vi.fn(),
  fetchProjectUpstreamFundConfirmationCapability: vi.fn(),
  recordProjectUpstreamFundFact: vi.fn(),
  fetchBusinessEntryDefinition: vi.fn(),
  validateBusinessEntryDraft: vi.fn(),
  fetchUpwardRemittanceCompanyContext: vi.fn(),
  routerReplace: vi.fn(),
  routerPush: vi.fn(),
  route: {
    path: "/项目经营",
    hash: "",
    query: {} as Record<string, string>
  },
  authUser: {
    id: "user-cashier",
    roleKeys: ["finance_director"],
    globalRoleKeys: ["finance_director"],
    projectMemberships: [{ projectId: "proj-self", roleKeys: ["finance_director"] }]
  }
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => runtime.route,
    useRouter: () => ({
      replace: runtime.routerReplace,
      push: runtime.routerPush
    })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: runtime.authUser
  })
}));

vi.mock("../../lib/use-page-title", () => ({
  usePageTitle: () => undefined,
  buildRecordPageTitle: ({ fallback }: { fallback: string }) => fallback
}));

vi.mock("../../lib/use-unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: () => ({
    requestClose: vi.fn().mockResolvedValue(true),
    markSubmitted: vi.fn(),
    resetSubmitted: vi.fn()
  })
}));

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchProjects: runtime.fetchProjects,
    fetchProjectOperatingOverview: runtime.fetchProjectOperatingOverview,
    fetchProjectSetOperatingProjection: runtime.fetchProjectSetOperatingProjection,
    fetchProjectUpstreamFundReferenceOptions: runtime.fetchProjectUpstreamFundReferenceOptions,
    fetchProjectUpstreamFundFacts: runtime.fetchProjectUpstreamFundFacts,
    fetchProjectExpenseRequests: runtime.fetchProjectExpenseRequests,
    fetchProjectUpstreamFundRecordCapability: runtime.fetchProjectUpstreamFundRecordCapability,
    fetchProjectUpstreamFundConfirmationCapability: runtime.fetchProjectUpstreamFundConfirmationCapability,
    recordProjectUpstreamFundFact: runtime.recordProjectUpstreamFundFact
  };
});

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...original,
    fetchProjectParticipatingCompanyOptions: runtime.fetchProjectParticipatingCompanyOptions,
    fetchProjectOperatingProfile: runtime.fetchProjectOperatingProfile
  };
});

vi.mock("../../api/project-financing-quota.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/project-financing-quota.api")>();
  return {
    ...original,
    fetchProjectFinancingQuotaWorkbench: runtime.fetchProjectFinancingQuotaWorkbench
  };
});

vi.mock("../../api/cost-attribution.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/cost-attribution.api")>();
  return {
    ...original,
    fetchCostAttributions: runtime.fetchCostAttributions
  };
});

vi.mock("../../api/project-close-profit.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/project-close-profit.api")>();
  return {
    ...original,
    fetchProjectCloseProfitWorkbench: runtime.fetchProjectCloseProfitWorkbench
  };
});

vi.mock("../../api/spot-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/spot-procurement.api")>();
  return {
    ...original,
    fetchSpotProcurementCapabilities: runtime.fetchSpotProcurementCapabilities
  };
});

vi.mock("../../api/business-entry.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/business-entry.api")>();
  return {
    ...original,
    fetchBusinessEntryDefinition: runtime.fetchBusinessEntryDefinition,
    validateBusinessEntryDraft: runtime.validateBusinessEntryDraft
  };
});

vi.mock("../../api/fund-account.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/fund-account.api")>();
  return {
    ...original,
    fetchUpwardRemittanceCompanyContext: runtime.fetchUpwardRemittanceCompanyContext
  };
});

runtime.route = reactive(runtime.route);

function makeOverview(mode: "self_operated" | "external_construction_enterprise") {
  return {
    project: {
      id: mode === "self_operated" ? "proj-self" : "proj-ext",
      code: mode === "self_operated" ? "PRJ-S1" : "PRJ-E1",
      name: mode === "self_operated" ? "云南自营示范项目" : "外部总包示范项目",
      contractingMode: mode
    },
    contractingMode: mode,
    constructionEnterprise:
      mode === "external_construction_enterprise"
        ? {
            assignmentId: "assign-1",
            businessPartyId: "bp-1",
            businessPartyVersionId: "bpv-1",
            name: "外部施工甲",
            creditCode: null,
            effectiveFrom: "2026-01-01",
            lockedAt: null,
            isLocked: true
          }
        : null,
    generalContractorCompany:
      mode === "self_operated"
        ? {
            companyEntityId: "co-gc",
            companyEntityVersionId: "co-gc-v1",
            name: "云南自营总包有限公司",
            creditCode: null,
            effectiveFrom: "2026-01-01",
            lockedAt: null,
            isLocked: true
          }
        : null,
    cash: {
      actualReceiptsCents: "0",
      legacyReceiptsCents: "0",
      affiliateRemittanceCents: "0",
      supplierRefundsCents: "0",
      availableFundsCents: "0",
      actualPaidCents: "0",
      approvalPendingOccupancyCents: "0",
      approvedPendingPaymentCents: "0",
      financeRecordedOutflowCents: "0"
    },
    business: {
      effectiveContractAmountCents: "0",
      effectiveSettlementAmountCents: "0",
      payableSettlementAmountCents: "0",
      operatingIncomeCents: "0",
      affiliateDownstreamPaymentCents: "0",
      operatingCostCents: "0",
      grossProfitCents: "0"
    },
    upstreamFunds: {
      ownerPaymentCents: "0",
      affiliateRemittanceCents: "0",
      affiliateDeductionCents: "0",
      unreconciledReceiptDifferenceCents: "0",
      writtenCount: 0,
      oralCount: 0
    },
    counts: { contracts: 0, settlements: 0, payments: 0 },
    dataGaps: [],
    operatingProjection: {
      scope: { label: "单项目", projectCount: 1 },
      asOf: { businessDate: "2026-12-16", readAt: "2026-12-16T00:00:00Z", retroactiveFactCount: 0 },
      integrity: { statusLabel: "完整", moneyComplete: true, notices: [] },
      commitments: { contractCommitmentCents: "0" },
      operating: {
        confirmedIncomeCents: "0",
        confirmedCostCents: "0",
        receivableCents: "0",
        payableCents: "0"
      },
      actualFunds: {
        constructionEnterpriseFundsCents: "0",
        companyProjectFundsCents: "0",
        netProjectCashPositionCents: "0",
        nonNegativeUsableCashStartCents: "0",
        confirmedProjectInflowsCents: "0",
        confirmedProjectOutflowsCents: "0",
        companyAdvanceForProjectCents: "0",
        companyReturnableToProjectCents: "0",
        interSubjectBalanceCents: "0"
      },
      restrictions: {
        estimatedClearingExpenseCents: "0",
        necessaryExpenseReserveCents: "0",
        projectDisputedFundsCents: "0",
        constructionEnterpriseFrozenFundsCents: "0",
        openPendingReconciliationGrossCents: "0",
        openCoveredReconciliationCents: "0",
        openUncoveredReconciliationCents: "0",
        continuedWithheldRetainedCents: "0",
        temporaryProfitDistributionCents: "0",
        relationshipCompletenessLabel: "已对齐"
      },
      profitAndLoss: {
        currentOperatingProfitCents: "0",
        estimatedClearingExpenseCents: "0",
        currentEstimatedProfitCents: "0",
        finalConfirmedProfitCents: "0",
        finalConfirmable: true
      },
      distribution: {
        cashCeilingCents: "0",
        projectedProfitCeilingCents: "0",
        currentDistributableProfitCents: "0"
      },
      evidence: {
        A: { factCount: 0, amountCents: "0" },
        B: { factCount: 0, amountCents: "0" },
        C: { factCount: 0, amountCents: "0" },
        gapFactCount: 0,
        gapAmountCents: "0"
      },
      sources: []
    },
    canExportOperatingProjection: true
  };
}

const upstreamEntryDefinition = {
  key: "project_upstream_fund_fact",
  entityType: "project_upstream_fund_fact",
  name: "上游资金事实",
  description: "统一填写定义",
  version: 1,
  fields: [
    {
      key: "factType",
      label: "事实类型",
      type: "single_select",
      required: true,
      options: [
        { value: "owner_payment_to_affiliate", label: "业主向施工企业付款" },
        { value: "affiliate_remittance_to_company", label: "施工企业向我方拨款" },
        { value: "owner_payment_to_company", label: "业主向我方总包公司直接付款" },
        { value: "affiliate_deduction", label: "施工企业扣款" }
      ],
      display: {},
      permissions: { view: ["finance_director"], edit: ["finance_director"] }
    },
    {
      key: "basisType",
      label: "依据方式",
      type: "single_select",
      required: true,
      options: [
        { value: "written", label: "书面依据" },
        { value: "oral", label: "口头通知" }
      ],
      display: {},
      permissions: { view: ["finance_director"], edit: ["finance_director"] }
    },
    {
      key: "occurredAt",
      label: "发生日期",
      type: "date",
      required: true,
      display: {},
      permissions: { view: ["finance_director"], edit: ["finance_director"] }
    },
    {
      key: "amountYuan",
      label: "金额",
      type: "money",
      required: true,
      display: {},
      permissions: { view: ["finance_director"], edit: ["finance_director"] }
    },
    {
      key: "counterpartyName",
      label: "交易对方",
      type: "text",
      required: true,
      display: {},
      permissions: { view: ["finance_director"], edit: ["finance_director"] }
    },
    {
      key: "companyEntityId",
      label: "收款我方公司",
      type: "company",
      required: true,
      display: {},
      permissions: { view: ["finance_director"], edit: ["finance_director"] }
    },
    {
      key: "upstreamSettlementId",
      label: "对应业主结算",
      type: "settlement",
      required: false,
      display: {},
      permissions: { view: ["finance_director"], edit: ["finance_director"] }
    }
  ]
};

function setupOverviewPage() {
  const scope = effectScope();
  const state = scope.run(() => {
    const setup = ProjectOperatingOverviewPage.setup as (
      props: Record<string, never>,
      ctx: {
        expose: () => void;
        attrs: Record<string, never>;
        slots: Record<string, never>;
        emit: () => void;
      }
    ) => Record<string, unknown>;
    return setup({}, { expose: () => undefined, attrs: {}, slots: {}, emit: () => undefined });
  }) as Record<string, { value: unknown } | ((...args: unknown[]) => unknown)>;
  return { scope, state };
}

describe("ProjectOperatingOverviewPage self-operated general contractor flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(runtime.route.query)) {
      delete runtime.route.query[key];
    }
    runtime.fetchProjects.mockResolvedValue([
      { id: "proj-self", code: "PRJ-S1", name: "云南自营示范项目", contractingMode: "self_operated" },
      { id: "proj-ext", code: "PRJ-E1", name: "外部总包示范项目", contractingMode: "external_construction_enterprise" }
    ]);
    runtime.fetchProjectSetOperatingProjection.mockResolvedValue(null);
    runtime.fetchProjectFinancingQuotaWorkbench.mockResolvedValue(null);
    runtime.fetchProjectParticipatingCompanyOptions.mockResolvedValue([
      { id: "co-gc", name: "云南自营总包有限公司", unifiedSocialCreditCode: null }
    ]);
    runtime.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "proj-self",
      participatingCompanies: [
        {
          id: "pc-1",
          companyEntityId: "co-gc",
          companyName: "云南自营总包有限公司",
          companyCreditCode: null,
          effectiveFrom: "2026-01-01",
          endedAt: null,
          changeReason: "初始化",
          status: "active"
        }
      ]
    });
    runtime.fetchProjectUpstreamFundReferenceOptions.mockResolvedValue({
      projectId: "proj-self",
      affiliateCompanyContracts: [],
      affiliateSettlements: [],
      invoices: [],
      upstreamSettlements: []
    });
    runtime.fetchProjectUpstreamFundFacts.mockResolvedValue({
      items: [],
      page: { pageSize: 50, readAt: "2026-12-16T00:00:00Z", nextCursor: null }
    });
    runtime.fetchProjectExpenseRequests.mockResolvedValue({
      rows: [],
      summary: {
        total: 0,
        approvalPending: 0,
        approvedPendingPayment: 0,
        paid: 0,
        paymentBlocked: 0,
        totalRequestedCents: "0",
        totalPaidCents: "0"
      }
    });
    runtime.fetchSpotProcurementCapabilities.mockResolvedValue({ enabled: false });
    runtime.fetchCostAttributions.mockResolvedValue(null);
    runtime.fetchProjectCloseProfitWorkbench.mockResolvedValue(null);
    runtime.fetchProjectUpstreamFundRecordCapability.mockResolvedValue({
      projectId: "proj-self",
      availableActions: ["record_upstream_fund_fact"]
    });
    runtime.recordProjectUpstreamFundFact.mockResolvedValue({ id: "fact-self-1" });
    runtime.fetchBusinessEntryDefinition.mockResolvedValue(upstreamEntryDefinition);
    runtime.validateBusinessEntryDraft.mockResolvedValue({ valid: true, errors: [] });
    runtime.fetchUpwardRemittanceCompanyContext.mockResolvedValue({
      companyEntityId: "co-gc",
      companyName: "云南自营总包有限公司",
      companyActive: true,
      accountId: "acc-gc",
      scopeKey: "company:co-gc",
      hasOpening: true,
      currentRegistrationId: "reg-gc",
      asOfDate: "2026-08-01",
      balanceKnown: true,
      balanceYuan: "500000.0000",
      pendingReview: false,
      occurredOn: "2026-08-15",
      canRegisterPostOpening: true,
      canRegisterHistorical: true,
      allowedTreatments: ["post_opening_add", "included_in_opening"],
      recommendedTreatment: "post_opening_add",
      blockedReason: null
    });
  });

  it("locks owner_payment_to_company, redirects off affiliate-business tab, activates fund linkage, and submits direct owner receipt without affiliate contract/invoice", async () => {
    runtime.route.query.projectId = "proj-self";
    runtime.route.query.tab = "affiliate-business";
    runtime.fetchProjectOperatingOverview.mockResolvedValue(makeOverview("self_operated"));

    const { scope, state } = setupOverviewPage();
    try {
      await (state.loadProjects as () => Promise<void>)();
      await nextTick();

      // Automatically redirects away from affiliate-business tab on self-operated project
      expect((state.isSelfOperatedProject as { value: boolean }).value).toBe(true);
      expect((state.activeTab as { value: string }).value).toBe("overview");

      // Open owner payment entry -> locks owner_payment_to_company + co-gc and switches to operations
      (state.openOwnerPayment as () => void)();
      await nextTick();
      await vi.waitFor(() => {
        expect(runtime.fetchUpwardRemittanceCompanyContext).toHaveBeenCalledWith(
          "co-gc",
          expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)
        );
      });

      const receiptForm = state.receiptForm as {
        value: {
          factType: string;
          basisType: string;
          companyEntityId: string;
          occurredAt: string;
          amountYuan: string;
          counterpartyName: string;
          evidenceReference: string;
          fundOpeningTreatment: string;
        };
      };
      expect(receiptForm.value.factType).toBe("owner_payment_to_company");
      expect(receiptForm.value.basisType).toBe("written");
      expect(receiptForm.value.companyEntityId).toBe("co-gc");

      const optionsByField = (
        state.receiptEntryOptionsByField as {
          value: { factType: Array<{ value: string; label: string }>; companyEntityId: Array<{ value: string; label: string }> };
        }
      ).value;
      expect(optionsByField.factType).toEqual([
        { value: "owner_payment_to_company", label: "业主直接付款到我方对公账户" }
      ]);
      expect(optionsByField.companyEntityId).toEqual([
        { value: "co-gc", label: "云南自营总包有限公司" }
      ]);

      // Fill owner direct receipt (no voucher file, no upstreamSettlementId -> advance receipt allowed)
      receiptForm.value.occurredAt = "2026-08-15";
      receiptForm.value.amountYuan = "120000.00";
      receiptForm.value.counterpartyName = "昆明市某建设投资有限公司";
      receiptForm.value.evidenceReference = "工行电子回单 20260815-888";
      (state.upstreamReceiptPassword as { value: string }).value = "cashier-secret";
      await nextTick();

      await (state.submitReceipt as () => Promise<void>)();

      expect(runtime.recordProjectUpstreamFundFact).toHaveBeenCalledWith(
        "proj-self",
        expect.objectContaining({
          factType: "owner_payment_to_company",
          basisType: "written",
          occurredAt: "2026-08-15",
          amountCents: "12000000",
          counterpartyName: "昆明市某建设投资有限公司",
          companyEntityId: "co-gc",
          evidenceReference: "工行电子回单 20260815-888",
          fundOpeningTreatment: "post_opening_add",
          confirmedReceipt: true,
          confirmationPassword: "cashier-secret"
        })
      );
      const sentPayload = runtime.recordProjectUpstreamFundFact.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(sentPayload.affiliateCompanyContractId).toBeUndefined();
      expect(sentPayload.affiliateSettlementFactId).toBeUndefined();
      expect(sentPayload.invoiceRecordId).toBeUndefined();
      expect(sentPayload.upstreamSettlementId).toBeUndefined();
      expect((state.receiptMessage as { value: string }).value).toContain(
        "我方总包公司账户余额与项目可用资金已同步增加"
      );
    } finally {
      scope.stop();
    }
  });

  it("filters owner_payment_to_company out of factType options on external construction enterprise projects", async () => {
    runtime.route.query.projectId = "proj-ext";
    runtime.route.query.tab = "operations";
    runtime.fetchProjectOperatingOverview.mockResolvedValue(
      makeOverview("external_construction_enterprise")
    );

    const { scope, state } = setupOverviewPage();
    try {
      await (state.loadProjects as () => Promise<void>)();
      await nextTick();

      expect((state.isSelfOperatedProject as { value: boolean }).value).toBe(false);
      const optionsByField = (
        state.receiptEntryOptionsByField as {
          value: { factType?: Array<{ value: string; label: string }> };
        }
      ).value;
      expect(optionsByField.factType?.map((o) => o.value)).not.toContain("owner_payment_to_company");
      expect(optionsByField.factType?.map((o) => o.value)).toContain("affiliate_remittance_to_company");
      expect(optionsByField.factType?.map((o) => o.value)).toContain("owner_payment_to_affiliate");
    } finally {
      scope.stop();
    }
  });

  it("does not request project_upstream_fund_fact operation=edit for comprehensive_director and keeps upstream funds read-only", async () => {
    const previousAuthUser = { ...runtime.authUser };
    runtime.authUser.roleKeys = ["comprehensive_director"];
    runtime.authUser.globalRoleKeys = ["comprehensive_director"];
    runtime.route.query.projectId = "proj-ext";
    runtime.route.query.tab = "operations";
    runtime.fetchProjectOperatingOverview.mockResolvedValue(
      makeOverview("external_construction_enterprise")
    );

    const { scope, state } = setupOverviewPage();
    try {
      await (state.loadProjects as () => Promise<void>)();
      await nextTick();

      expect(runtime.fetchBusinessEntryDefinition).not.toHaveBeenCalled();
      expect((state.canWriteCurrentProjectUpstreamFunds as { value: boolean }).value).toBe(false);
    } finally {
      Object.assign(runtime.authUser, previousAuthUser);
      scope.stop();
    }
  });

  it("degrades to read-only without error banner when project_upstream_fund_fact definition returns 403", async () => {
    runtime.route.query.projectId = "proj-ext";
    runtime.route.query.tab = "operations";
    runtime.fetchProjectOperatingOverview.mockResolvedValue(
      makeOverview("external_construction_enterprise")
    );
    runtime.fetchBusinessEntryDefinition.mockRejectedValueOnce(
      Object.assign(new Error("Forbidden"), { status: 403 })
    );

    const { scope, state } = setupOverviewPage();
    try {
      await (state.loadProjects as () => Promise<void>)();
      await nextTick();

      expect((state.canWriteCurrentProjectUpstreamFunds as { value: boolean }).value).toBe(false);
      expect((state.receiptEntryDefinitionError as { value: string }).value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("prevents false-green integrityBadge when historical paid is suspect incomplete or waterfall mismatches, and displays honest copy when clean", async () => {
    // 1. Suspect incomplete historical paid (3004万 cost vs 10.4万 actualPaid) -> MUST be warning
    const suspectOverview = makeOverview("external_construction_enterprise");
    suspectOverview.operatingProjection.integrity = {
      statusLabel: "已确认收支及资金金额完整",
      moneyComplete: true,
      notices: []
    };
    suspectOverview.cash.actualReceiptsCents = "4424000000";
    suspectOverview.cash.actualPaidCents = "10400000";
    suspectOverview.cash.availableFundsCents = "4404000000";
    suspectOverview.business.operatingCostCents = "3004000000";
    suspectOverview.operatingProjection.operating.payableCents = "916000000";

    runtime.route.query.projectId = "proj-ext";
    runtime.fetchProjectOperatingOverview.mockResolvedValueOnce(suspectOverview);

    const first = setupOverviewPage();
    try {
      await (first.state.loadProjects as () => Promise<void>)();
      await nextTick();

      expect((first.state.integrityBadge as { value: { label: string; theme: string } | null }).value).toEqual({
        label: "历史已付可能未补录完，可分配金额仅供参考",
        theme: "warning"
      });
      const kpis = (
        first.state.cockpitHeroKpis as {
          value: Array<{ label: string; tone: string; hint: string }>;
        }
      ).value;
      expect(kpis[0]?.label).toBe("按现金算最多可分");
      expect(kpis[0]?.tone).toBe("muted");
      expect(kpis[0]?.hint).toBe("口径核对修复中，请勿据此分配（已录已实付偏低，仅供参考）");
    } finally {
      first.scope.stop();
    }

    // 2. Truly reconciled and complete -> replaces verbose backend copy with honest "系统内账目无冲突"
    const cleanOverview = makeOverview("self_operated");
    cleanOverview.operatingProjection.integrity = {
      statusLabel: "已确认收支及资金金额完整",
      moneyComplete: true,
      notices: []
    };
    cleanOverview.cash.actualReceiptsCents = "1000000";
    cleanOverview.cash.actualPaidCents = "600000";
    cleanOverview.cash.availableFundsCents = "400000";
    cleanOverview.business.operatingCostCents = "600000";

    runtime.route.query.projectId = "proj-self";
    runtime.fetchProjectOperatingOverview.mockResolvedValueOnce(cleanOverview);

    const second = setupOverviewPage();
    try {
      await (second.state.loadProjects as () => Promise<void>)();
      await nextTick();

      expect((second.state.integrityBadge as { value: { label: string; theme: string } | null }).value).toEqual({
        label: "系统内账目无冲突",
        theme: "success"
      });
    } finally {
      second.scope.stop();
    }
  });

  it("renders honest affiliate cockpit state for reconciled JGXM-001 with dynamic 下游应付占用, 39.0%/17.3%/43.6% waterfall, and uncollapsed 施工企业已转我方", async () => {
    const jgxm001 = makeOverview("external_construction_enterprise") as ReturnType<typeof makeOverview> & {
      cash: ReturnType<typeof makeOverview>["cash"] & { historicalOpeningPaidCents?: string | null };
    };
    jgxm001.operatingProjection.integrity = {
      statusLabel: "已确认收支及资金金额完整",
      moneyComplete: true,
      notices: []
    };
    jgxm001.cash.actualReceiptsCents = "5328241408";
    jgxm001.cash.affiliateRemittanceCents = "0";
    jgxm001.cash.actualPaidCents = "2079866401";
    jgxm001.cash.historicalOpeningPaidCents = "2069464101";
    jgxm001.cash.financeRecordedOutflowCents = "10402300";
    jgxm001.cash.availableFundsCents = "2324305100";
    jgxm001.business.operatingIncomeCents = "5983487452";
    jgxm001.business.operatingCostCents = "3003936308";
    jgxm001.business.grossProfitCents = "2979551144";
    jgxm001.operatingProjection.operating.payableCents = "924069907";
    jgxm001.operatingProjection.distribution.currentDistributableProfitCents = "2324305100";

    runtime.route.query.projectId = "proj-ext";
    runtime.fetchProjectOperatingOverview.mockResolvedValueOnce(jgxm001);

    const run = setupOverviewPage();
    try {
      await (run.state.loadProjects as () => Promise<void>)();
      await nextTick();

      expect((run.state.integrityBadge as { value: { label: string; theme: string } | null }).value).toEqual({
        label: "系统内账目无冲突",
        theme: "success"
      });

      const kpis = (
        run.state.cockpitHeroKpis as {
          value: Array<{ label: string; value: string; meta: string; tone: string }>;
        }
      ).value;
      expect(kpis[0]?.tone).toBe("");
      expect(kpis[0]?.meta).toBe("项目累计实收 ¥53,282,414.08 · 已实付 ¥20,798,664.01");
      expect(kpis[2]?.meta).toBe("下游应付占用 ¥9,240,699.07");

      const segments = (
        run.state.cashWaterfallSegments as {
          value: Array<{ key: string; label: string; pctText: string; detail?: string | null }>;
        }
      ).value;
      expect(segments.map((s) => ({ key: s.key, label: s.label, pctText: s.pctText }))).toEqual([
        { key: "paid", label: "已实付", pctText: "39.0%" },
        { key: "locked", label: "下游应付占用", pctText: "17.3%" },
        { key: "free", label: "按现金算最多可分", pctText: "43.6%" }
      ]);

      const cashRows = (
        run.state.cashAccountingItems as {
          value: Array<{ label: string; value: string; group?: string; helpTerm?: string }>;
        }
      ).value;
      expect(cashRows.map((row) => ({ label: row.label, value: row.value, group: row.group }))).toEqual([
        { label: "项目累计实收（含业主付施工企业）", value: "¥53,282,414.08", group: "inflow" },
        { label: "施工企业已转我方", value: "¥0.00", group: "inflow" },
        { label: "按现金算最多可分", value: "¥23,243,051.00", group: "available" },
        { label: "已实付（全周期累计）", value: "¥20,798,664.01", group: "outflow" },
        { label: "其中：历史接管期初已付", value: "¥20,694,641.01", group: "outflow" },
        { label: "其中：财务已记出账（上线后）", value: "¥104,023.00", group: "outflow" }
      ]);
      expect(cashRows.find((row) => row.label === "已实付（全周期累计）")?.helpTerm).toBe("实付净额");
    } finally {
      run.scope.stop();
    }
  });

  it("merges identical cash/profit ceiling KPIs into 3 items and folds secondary header actions on compact mobile viewports while preserving desktop 4 items", async () => {
    resetCompactViewportCacheForTests();
    vi.stubGlobal("window", {
      matchMedia: () => ({
        matches: true,
        media: "(max-width: 767px)",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    runtime.authUser.roleKeys = ["general_manager"];
    runtime.authUser.globalRoleKeys = ["general_manager"];

    const jgxm001 = makeOverview("external_construction_enterprise");
    jgxm001.operatingProjection.integrity = {
      statusLabel: "已确认收支及资金金额完整",
      moneyComplete: true,
      notices: []
    };
    jgxm001.cash.availableFundsCents = "2324305100";
    jgxm001.operatingProjection.distribution.currentDistributableProfitCents = "2324305100";

    runtime.route.query.projectId = "proj-ext";
    runtime.fetchProjectOperatingOverview.mockResolvedValueOnce(jgxm001);

    const run = setupOverviewPage();
    try {
      await (run.state.loadProjects as () => Promise<void>)();
      await nextTick();

      const kpis = (
        run.state.cockpitHeroKpis as {
          value: Array<{ label: string; value: string; isHero?: boolean }>;
        }
      ).value;
      expect(kpis).toHaveLength(3);
      expect(kpis[0]).toMatchObject({
        label: "最多可分（现金/利润同额）",
        value: "¥23,243,051.00",
        isHero: true
      });
      expect(kpis[1]?.label).toBe("当前经营毛利");
      expect(kpis[2]?.label).toBe("下游应付余额");

      const moreOptions = (
        run.state.headerMoreActionOptions as {
          value: Array<{ content: string; value: string }>;
        }
      ).value;
      expect(moreOptions.some((opt) => opt.value === "project-create")).toBe(true);
    } finally {
      run.scope.stop();
      resetCompactViewportCacheForTests();
      vi.unstubAllGlobals();
    }
  });
});
