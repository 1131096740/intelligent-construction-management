import { readFileSync } from "node:fs";
import { createRenderer, createSSRApp, defineComponent, effectScope, h, nextTick, reactive, ref, type Component, type Ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { routeLocationKey, routerKey } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import type { FundAccount } from "../api/fund-account.api";
import type { FundTransfer } from "../api/fund-account-transfer.api";
import type { PublicCashHandover } from "../api/public-cash-handover.api";
import type { EmployeeApplication } from "../api/employee-onboarding.api";

const runtime = vi.hoisted(() => ({
  route: {
    path: "/资金办理",
    hash: "",
    query: {} as Record<string, string | string[] | undefined>
  },
  routerReplace: vi.fn(),
  routerPush: vi.fn(),
  fetchFundAccountTransfers: vi.fn(),
  fetchPublicCashHandovers: vi.fn(),
  fetchEconomicReviews: vi.fn(),
  fetchEmployeeApplications: vi.fn(),
  fetchFundsWorkbench: vi.fn(),
  fetchProjects: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  fetchOwnerSettlementPayments: vi.fn(),
  fetchProjectAffiliateBusinessFacts: vi.fn(),
  fetchProjectAffiliateCompanyContracts: vi.fn(),
  fetchContractCounterparties: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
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
      push: runtime.routerPush,
      resolve: (to: unknown) => ({ href: String(to) })
    })
  };
});

vi.mock("../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "actor-1",
      name: "测试账号",
      roleKeys: ["chairman", "finance_director", "contract_director"],
      globalRoleKeys: ["chairman", "finance_director", "contract_director"]
    }
  })
}));

vi.mock("../composables/useCompactViewport", () => ({
  useCompactViewport: () => ref(false)
}));

vi.mock("../api/fund-account-transfer.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/fund-account-transfer.api")>();
  return {
    ...original,
    fetchFundAccountTransfers: runtime.fetchFundAccountTransfers
  };
});

vi.mock("./funds/fund-transfer-command", () => ({
  readFundTransferCommand: () => null,
  submitFundTransferCommand: vi.fn()
}));

vi.mock("../api/public-cash-handover.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/public-cash-handover.api")>();
  return {
    ...original,
    fetchPublicCashHandovers: runtime.fetchPublicCashHandovers
  };
});

vi.mock("../api/contract-economic-review.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/contract-economic-review.api")>();
  return {
    ...original,
    fetchEconomicReviews: runtime.fetchEconomicReviews,
    fetchContractCounterparties: runtime.fetchContractCounterparties
  };
});

vi.mock("../api/employee-onboarding.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/employee-onboarding.api")>();
  return {
    ...original,
    fetchEmployeeApplications: runtime.fetchEmployeeApplications
  };
});

vi.mock("../api/funds-workbench.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/funds-workbench.api")>();
  return {
    ...original,
    fetchFundsWorkbench: runtime.fetchFundsWorkbench
  };
});

vi.mock("../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/core-flow-read.api")>();
  return {
    ...original,
    fetchProjects: runtime.fetchProjects,
    fetchProjectAffiliateBusinessFacts: runtime.fetchProjectAffiliateBusinessFacts,
    fetchProjectAffiliateCompanyContracts: runtime.fetchProjectAffiliateCompanyContracts
  };
});

vi.mock("../api/project-operating-profile.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/project-operating-profile.api")>();
  return {
    ...original,
    fetchProjectOperatingProfile: runtime.fetchProjectOperatingProfile
  };
});

vi.mock("../api/owner-ledger.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/owner-ledger.api")>();
  return {
    ...original,
    fetchOwnerSettlementPayments: runtime.fetchOwnerSettlementPayments
  };
});

import FundAccountTransfers from "./funds/FundAccountTransfers.vue";
import PublicCashHandoverPanel from "./funds/PublicCashHandoverPanel.vue";
import ContractEconomicReviewPanel from "../components/ContractEconomicReviewPanel.vue";
import EmployeeApplicationsCard from "./organization/components/EmployeeApplicationsCard.vue";
import FundsWorkbenchPage from "./funds/FundsWorkbenchPage.vue";
import OwnerSettlementPaymentPage from "./projects/OwnerSettlementPaymentPage.vue";
import AffiliateBusinessLedgerPanel from "./projects/components/AffiliateBusinessLedgerPanel.vue";

runtime.route = reactive(runtime.route);

function resetRouteQuery(next: Record<string, string | string[] | undefined> = {}) {
  for (const key of Object.keys(runtime.route.query)) {
    delete runtime.route.query[key];
  }
  Object.assign(runtime.route.query, next);
}

function registerSimpleTDesignStubs(app: ReturnType<typeof createSSRApp>) {
  const passthrough = (tag = "div") =>
    defineComponent({
      inheritAttrs: true,
      setup(_, { slots, attrs }) {
        return () => h(tag, attrs, slots.default?.());
      }
    });
  for (const name of [
    "TCard",
    "TSpace",
    "TAlert",
    "TButton",
    "TEmpty",
    "TTag",
    "TPopconfirm",
    "TLoading",
    "TInput",
    "TTextarea",
    "TSelect",
    "TCheckbox",
    "TDialog",
    "TFormItem",
    "TRadio",
    "TRadioGroup",
    "TLink",
    "TTabs",
    "TTabPanel"
  ]) {
    app.component(name, passthrough("div"));
  }
  app.component(
    "JgStatusTag",
    defineComponent({
      props: { label: { type: String, required: true } },
      setup(props) {
        return () => h("span", { class: "jg-status-tag-test" }, props.label);
      }
    })
  );
  app.component("DutySmsStatusPanel", passthrough("div"));
  app.component("ApprovalWithdrawDialog", passthrough("div"));
  app.component("ApprovalDocumentDownload", passthrough("div"));
  app.component("SensitiveActionDialog", passthrough("div"));
  app.component("JgFullscreenActionPage", passthrough("div"));
  app.component("JgMoneyInput", passthrough("div"));
  app.component("BankFeeOptionalField", passthrough("div"));
  app.component("BusinessEntryForm", passthrough("div"));
  app.component("JgLedgerTable", passthrough("div"));
  app.component("AccountCredentialDialog", passthrough("div"));
}

async function flushMicrotasks() {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

describe("PR 2 frontend deep-link anchoring", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    vi.clearAllMocks();
    resetRouteQuery();
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear()
    });
    vi.stubGlobal("navigator", { locks: {} });
    runtime.fetchProjects.mockResolvedValue([
      { id: "proj-1", code: "XM-01", name: "示范项目一" },
      { id: "proj-2", code: "XM-02", name: "示范项目二" }
    ]);
    runtime.fetchProjectOperatingProfile.mockResolvedValue(null);
    runtime.fetchProjectAffiliateCompanyContracts.mockResolvedValue({ contracts: [] });
    runtime.fetchContractCounterparties.mockResolvedValue([]);
    runtime.fetchFundsWorkbench.mockResolvedValue({
      view: "all",
      source: "all",
      items: [],
      viewCounts: {
        all: 0,
        pending_action: 0,
        in_progress: 0,
        pending_funds: 0,
        partial_payment: 0,
        pending_refund: 0,
        pending_evidence: 0,
        completed: 0
      },
      sourceCounts: {
        contract_payment: 0,
        spot_procurement_payment: 0,
        expense_reimbursement: 0,
        incidental_expense: 0,
        loan_disbursement: 0
      }
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("1a. FundAccountTransfers reads ?transferId= and highlights only the matching transfer card", async () => {
    const transfers: FundTransfer[] = [
      {
        id: "tr-1",
        revision: 1,
        status: "pending_receipt",
        sourceScopeKey: "public_cash",
        destinationScopeKey: "company:a",
        amountYuan: "100.0000",
        transferredOn: "2026-12-20",
        evidenceReference: "凭据一",
        actions: [],
        canReceive: true,
        canResolveRejection: false
      },
      {
        id: "tr-2",
        revision: 1,
        status: "pending_receipt",
        sourceScopeKey: "company:a",
        destinationScopeKey: "public_cash",
        amountYuan: "200.0000",
        transferredOn: "2026-12-21",
        evidenceReference: "凭据二",
        actions: [],
        canReceive: true,
        canResolveRejection: false
      }
    ];
    runtime.fetchFundAccountTransfers.mockResolvedValue({
      canRegisterCash: true,
      canRegisterCompany: true,
      transfers
    });

    const panel = FundAccountTransfers as unknown as Component & {
      setup: (props: object, ctx: object) => {
        model: Ref<{ transfers: FundTransfer[] } | null>;
        focusTransferId: Ref<string>;
      };
    };
    let bindings!: {
      model: Ref<{ transfers: FundTransfer[] } | null>;
      focusTransferId: Ref<string>;
    };

    const app = createSSRApp(
      {
        ...panel,
        setup(props: object, ctx: object) {
          bindings = panel.setup(props, ctx);
          bindings.model.value = { transfers };
          return bindings;
        }
      } as Component,
      {
        accounts: [
          {
            scopeKey: "public_cash",
            name: "公共现金",
            kind: "public_cash",
            active: true,
            currentRegistrationId: "reg-1",
            balanceYuan: "500.0000",
            sources: []
          } as unknown as FundAccount
        ],
        projects: [],
        accountLoading: false
      }
    );
    app.provide(routeLocationKey, reactive({ path: "/资金账户", query: { tab: "transfers", transferId: "tr-2" }, hash: "" }) as never);
    registerSimpleTDesignStubs(app);

    const html = await renderToString(app);
    expect(bindings.focusTransferId.value).toBe("tr-2");
    expect(html).toContain('data-deep-link-id="tr-2"');
    expect(html).toContain('data-deep-link-focus="true"');
    expect(html.match(/当前定位/g)?.length).toBe(1);
  });

  it("1b. PublicCashHandoverPanel reads ?handoverId=, highlights target card, and auto-selects when canConfirm", async () => {
    const handovers: PublicCashHandover[] = [
      {
        id: "ho-1",
        status: "confirmed",
        fromName: "甲",
        toName: "乙",
        startedByName: "甲",
        deliveredYuan: "100.0000",
        expectedBalanceYuan: "100.0000",
        evidenceReference: "旧交接",
        createdAt: "2026-12-20T01:00:00.000Z",
        canConfirm: false,
        canWithdraw: false,
        canRecoverStart: false,
        canRecoverConfirmation: false,
        confirmation: null
      },
      {
        id: "ho-2",
        status: "pending",
        fromName: "乙",
        toName: "丙",
        startedByName: "乙",
        deliveredYuan: "200.0000",
        expectedBalanceYuan: "200.0000",
        evidenceReference: "待接收交接",
        createdAt: "2026-12-21T01:00:00.000Z",
        canConfirm: true,
        canWithdraw: false,
        canRecoverStart: false,
        canRecoverConfirmation: false,
        confirmation: null
      }
    ];
    runtime.fetchPublicCashHandovers.mockResolvedValue({
      currentCustodian: { id: "u-1", name: "乙", isActive: true },
      candidates: [],
      canClaimInitial: false,
      canStart: false,
      canRecoverInitial: false,
      handovers
    });

    const panel = PublicCashHandoverPanel as unknown as Component & {
      setup: (props: object, ctx: object) => {
        model: Ref<{ handovers: PublicCashHandover[] } | undefined>;
        selected: Ref<PublicCashHandover | null>;
        focusHandoverId: Ref<string>;
      };
    };

    const noopRenderer = createRenderer({
      createElement: () => ({}),
      createText: () => ({}),
      createComment: () => ({}),
      insert: () => undefined,
      remove: () => undefined,
      setText: () => undefined,
      setElementText: () => undefined,
      patchProp: () => undefined,
      parentNode: () => null,
      nextSibling: () => null
    });

    // Case A: canConfirm=true -> live mount loads handovers and auto-selects ho-2
    let bindingsConfirmable!: ReturnType<typeof panel.setup>;
    const appConfirmable = noopRenderer.createApp(
      {
        ...panel,
        setup(props: object, ctx: object) {
          bindingsConfirmable = panel.setup(props, ctx);
          return bindingsConfirmable;
        }
      } as Component,
      { canOperate: true }
    );
    appConfirmable.provide(routeLocationKey, reactive({ path: "/资金账户", query: { tab: "handover", handoverId: "ho-2" }, hash: "" }) as never);
    registerSimpleTDesignStubs(appConfirmable as unknown as ReturnType<typeof createSSRApp>);
    appConfirmable.mount({});
    await flushMicrotasks();

    expect(bindingsConfirmable.focusHandoverId.value).toBe("ho-2");
    expect(bindingsConfirmable.selected.value?.id).toBe("ho-2");
    appConfirmable.unmount();

    // Case B: canConfirm=false -> does not auto-select ho-1
    let bindingsReadonly!: ReturnType<typeof panel.setup>;
    const appReadonly = noopRenderer.createApp(
      {
        ...panel,
        setup(props: object, ctx: object) {
          bindingsReadonly = panel.setup(props, ctx);
          return bindingsReadonly;
        }
      } as Component,
      { canOperate: true }
    );
    appReadonly.provide(routeLocationKey, reactive({ path: "/资金账户", query: { tab: "handover", handoverId: "ho-1" }, hash: "" }) as never);
    registerSimpleTDesignStubs(appReadonly as unknown as ReturnType<typeof createSSRApp>);
    appReadonly.mount({});
    await flushMicrotasks();

    expect(bindingsReadonly.focusHandoverId.value).toBe("ho-1");
    expect(bindingsReadonly.selected.value).toBeNull();
    appReadonly.unmount();

    // Case C: SSR snapshot confirms data-deep-link-id/focus attributes & 当前定位 tag on ho-2 only
    const appSsr = createSSRApp(
      {
        ...panel,
        setup(props: object, ctx: object) {
          const b = panel.setup(props, ctx);
          b.model.value = { handovers };
          return b;
        }
      } as Component,
      { canOperate: true }
    );
    appSsr.provide(routeLocationKey, reactive({ path: "/资金账户", query: { tab: "handover", handoverId: "ho-2" }, hash: "" }) as never);
    registerSimpleTDesignStubs(appSsr);
    const html = await renderToString(appSsr);
    expect(html).toContain('data-deep-link-id="ho-2"');
    expect(html).toContain('data-deep-link-focus="true"');
    expect(html.match(/当前定位/g)?.length).toBe(1);
  });

  it("2. ContractEconomicReviewPanel marks focused reviewId with 当前待复核 and ContractRelationshipLedger forwards route.query.reviewId", async () => {
    const panel = ContractEconomicReviewPanel as unknown as Component & {
      setup: (props: object, ctx: object) => {
        data: Ref<unknown>;
      };
    };
    const reviewData = {
      canPrepare: false,
      canReview: true,
      documents: [],
      candidates: [],
      pendingSettlements: [],
      reviews: [
        {
          id: "rev-1",
          revision: 1,
          status: "pending_review",
          leftSourceRef: "left-1",
          rightSourceRef: "right-1",
          relation: "independent",
          reason: "复核一",
          coverage: [],
          canContractReview: true,
          canFinanceReview: false,
          canWithdraw: false
        },
        {
          id: "rev-2",
          revision: 1,
          status: "pending_finance",
          leftSourceRef: "left-2",
          rightSourceRef: "right-2",
          relation: "supplement",
          reason: "复核二",
          coverage: [],
          canContractReview: false,
          canFinanceReview: true,
          canWithdraw: false
        }
      ]
    };
    runtime.fetchEconomicReviews.mockResolvedValue(reviewData);

    const app = createSSRApp(
      {
        ...panel,
        setup(props: object, ctx: object) {
          const b = panel.setup(props, ctx);
          b.data.value = reviewData;
          return b;
        }
      } as Component,
      { projectId: "proj-1", focusReviewId: "rev-2" }
    );
    registerSimpleTDesignStubs(app);
    const html = await renderToString(app);
    expect(html).toContain('data-deep-link-id="rev-2"');
    expect(html).toContain('data-deep-link-focus="true"');
    expect(html.match(/当前待复核/g)?.length).toBe(1);

    const ledgerSource = readFileSync(
      new URL("../components/ContractRelationshipLedger.vue", import.meta.url),
      "utf8"
    );
    expect(ledgerSource).toContain('readSingleRouteQuery(route.query, "reviewId")');
    expect(ledgerSource).toContain(':focus-review-id="focusReviewId"');
  });

  it("3. EmployeeApplicationsCard auto-opens matching pending application, clears query on close, and shows hint when already processed", async () => {
    const directory = {
      summary: { departments: 1, activeUsers: 1, inactiveUsers: 0, positions: 1 },
      departments: [{ id: "dept-1", name: "综合部", parentId: null, isActive: true, children: [] }],
      users: [],
      projects: [],
      positions: [{ id: "pos-1", key: "employee", name: "普通员工" }]
    };
    const capabilities = {
      canReviewApplications: true,
      canApproveImportantEmployees: true,
      canManageUsers: true,
      canManageRoles: true,
      canCreateUser: true,
      canManageDepartments: true,
      manageableDepartmentIds: ["dept-1"],
      manageableUserIds: [],
      manageableRoleKeys: ["employee"]
    };
    const pendingApp: EmployeeApplication = {
      id: "app-pending-1",
      name: "新员工甲",
      phone: "13900001111",
      status: "pending",
      revision: 1,
      reason: "",
      createdAt: "2026-12-28T01:00:00.000Z",
      phoneVerified: true,
      mustChangePassword: false
    };
    runtime.fetchEmployeeApplications.mockResolvedValue({
      pendingCount: 1,
      applications: [pendingApp]
    });

    const card = EmployeeApplicationsCard as unknown as Component & {
      setup: (props: object, ctx: object) => {
        load: () => Promise<void>;
        close: () => void;
        selected: Ref<EmployeeApplication | null>;
        focusNotice: Ref<string>;
        visible: Ref<boolean>;
      };
    };

    // Case A: actionable pending application -> auto-opens & clears query on close
    const injectedRouteA = reactive({
      path: "/员工管理",
      query: { view: "people", applicationId: "app-pending-1" },
      hash: ""
    });
    const replaceSpy = vi.fn();
    let bindingsA!: ReturnType<typeof card.setup>;
    const appA = createSSRApp(
      {
        ...card,
        setup(props: object, ctx: object) {
          bindingsA = card.setup(props, ctx);
          return bindingsA;
        }
      } as Component,
      { directory, capabilities, refreshKey: 0 }
    );
    appA.provide(routeLocationKey, injectedRouteA as never);
    appA.provide(routerKey, { replace: replaceSpy } as never);
    registerSimpleTDesignStubs(appA);
    await renderToString(appA);
    await bindingsA.load();
    await flushMicrotasks();

    expect(bindingsA.selected.value?.id).toBe("app-pending-1");
    expect(bindingsA.focusNotice.value).toBe("");
    bindingsA.close();
    expect(bindingsA.selected.value).toBeNull();
    expect(replaceSpy).toHaveBeenCalledWith({
      path: "/员工管理",
      query: { view: "people" },
      hash: ""
    });

    // Case B: already processed application -> keeps card visible with info alert hint
    runtime.fetchEmployeeApplications.mockResolvedValueOnce({
      pendingCount: 0,
      applications: [{ ...pendingApp, id: "app-done-9", status: "approved" }]
    });
    const injectedRouteB = reactive({
      path: "/员工管理",
      query: { view: "people", registrationId: "app-done-9" },
      hash: ""
    });
    let bindingsB!: ReturnType<typeof card.setup>;
    const appB = createSSRApp(
      {
        ...card,
        setup(props: object, ctx: object) {
          bindingsB = card.setup(props, ctx);
          return bindingsB;
        }
      } as Component,
      { directory, capabilities, refreshKey: 0 }
    );
    appB.provide(routeLocationKey, injectedRouteB as never);
    appB.provide(routerKey, { replace: vi.fn() } as never);
    registerSimpleTDesignStubs(appB);
    await renderToString(appB);
    await bindingsB.load();
    await flushMicrotasks();

    expect(bindingsB.selected.value).toBeNull();
    expect(bindingsB.visible.value).toBe(true);
    expect(bindingsB.focusNotice.value).toContain("该入职申请已处理或当前账号无权审核");
  });

  it("4. ContractTakeoverPage shows batch info alert when ?batchId= is present in list mode", () => {
    const source = readFileSync(
      new URL("./contracts/ContractTakeoverPage.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain('readSingleRouteQuery(route.query, "batchId")');
    expect(source).toContain('v-if="routeBatchId"');
    expect(source).toContain("已按该历史接管批次所属项目筛选");
  });

  it("5. ProjectOperatingOverviewPage forwards recordId/subTab/focusSection and AffiliateBusinessLedgerPanel switches activeTab", async () => {
    runtime.fetchProjectAffiliateBusinessFacts.mockResolvedValue({
      availableActions: [],
      contracts: [
        {
          id: "aff-c-1",
          ledgerId: "l-c-1",
          entryKind: "original",
          status: "pending_confirm",
          counterpartyName: "分包甲",
          externalContractReference: "EXT-01",
          contractType: "labor",
          amountCents: "10000",
          signedAt: "2026-12-01",
          description: "",
          basisType: "written",
          availableActions: []
        }
      ],
      settlements: [
        {
          id: "aff-s-2",
          ledgerId: "l-s-2",
          contractLedgerId: "l-c-1",
          entryKind: "original",
          status: "pending_confirm",
          counterpartyName: "分包甲",
          periodLabel: "2026-12",
          amountCents: "5000",
          settledAt: "2026-12-10",
          description: "",
          basisType: "written",
          affiliateCompanyContractId: null,
          availableActions: []
        }
      ],
      payments: [
        {
          id: "aff-p-3",
          ledgerId: "l-p-3",
          contractLedgerId: "l-c-1",
          entryKind: "original",
          status: "pending_confirm",
          counterpartyName: "分包甲",
          externalPaymentReference: "PAY-01",
          paymentKind: "progress",
          amountCents: "3000",
          paidAt: "2026-12-15",
          description: "",
          basisType: "written",
          availableActions: []
        }
      ]
    });

    const scope = effectScope();
    const reactiveProps = reactive({
      projectId: "proj-1",
      startWithUpwardSettlement: undefined,
      initialPaymentRequestId: undefined,
      initialQuickAction: undefined,
      initialSubTab: "settlement",
      focusRecordId: "aff-s-2",
      contractsOnly: undefined,
      openCreateSignal: undefined,
      onChanged: undefined,
      "onCreate-capability": undefined,
      "onSelect-progress": undefined
    });
    const vm = scope.run(() =>
      AffiliateBusinessLedgerPanel.setup!(reactiveProps, {
        attrs: {},
        slots: {},
        emit: () => undefined,
        expose: () => undefined
      })
    ) as unknown as {
      activeTab: Ref<string>;
      load: () => Promise<void>;
    };

    try {
      expect(vm.activeTab.value).toBe("settlement");
      await vm.load();
      await nextTick();

      reactiveProps.initialSubTab = "payment";
      reactiveProps.focusRecordId = "aff-p-3";
      await nextTick();
      expect(vm.activeTab.value).toBe("payment");
    } finally {
      scope.stop();
    }

    const overviewSource = readFileSync(
      new URL("./projects/ProjectOperatingOverviewPage.vue", import.meta.url),
      "utf8"
    );
    expect(overviewSource).toContain('readSingleRouteQuery(route.query, "recordId")');
    expect(overviewSource).toContain("normalizeAffiliateBusinessSubTab(route.query.subTab)");
    expect(overviewSource).toContain('readSingleRouteQuery(route.query, "focusSection")');
    expect(overviewSource).toContain(':focus-record-id="routeFocusSection === \'cost-attribution\' ? routeFocusRecordId : \'\'"');
    expect(overviewSource).toContain(':initial-sub-tab="routeFocusSubTab"');

    const ownerContractSource = readFileSync(
      new URL("./projects/components/OwnerContractPanel.vue", import.meta.url),
      "utf8"
    );
    expect(ownerContractSource).toContain(':data-deep-link-id="supp.id"');
    expect(ownerContractSource).toContain('label="当前定位"');

    const costAttrSource = readFileSync(
      new URL("./projects/components/ProjectPublicCashCostAttributionPanel.vue", import.meta.url),
      "utf8"
    );
    expect(costAttrSource).toContain(':data-deep-link-id="row.activeConfirmationId || undefined"');
    expect(costAttrSource).toContain(':data-deep-link-id="row.id"');
  });

  it("6. OwnerSettlementPaymentPage reads ?recordId= and anchors matching settlement or payment tab", async () => {
    resetRouteQuery({ projectId: "proj-1", recordId: "set-2" });
    runtime.fetchOwnerSettlementPayments.mockResolvedValue({
      projectId: "proj-1",
      projectName: "示范项目一",
      operatingLedgerEffectiveDate: "2026-01-01",
      defaultOwnerName: "甲方业主",
      summary: {
        ownerSettledTotalYuan: "1000.00",
        downstreamTotalSettledYuan: "500.00",
        downstreamInBookSettledYuan: "500.00",
        downstreamOffBookSettledYuan: "0.00",
        settlementVarianceYuan: "500.00",
        isOverSettled: false,
        ownerPaidTotalYuan: "400.00",
        ownerReceivableBalanceYuan: "600.00",
        receivableCollectionRate: 40
      },
      actions: {
        canRecordSettlement: true,
        canReverseSettlement: false,
        canRecordPayment: true
      },
      settlements: [
        {
          id: "set-1",
          ownerName: "甲方业主",
          periodLabel: "第1期",
          settledAt: "2026-11-01",
          amountYuan: "400.00",
          isHistorical: false,
          remark: null,
          voucherFileId: null,
          voucherFileName: null,
          recordedByName: "张三",
          recordedAt: "2026-11-01T08:00:00.000Z"
        },
        {
          id: "set-2",
          ownerName: "甲方业主",
          periodLabel: "第2期",
          settledAt: "2026-12-01",
          amountYuan: "600.00",
          isHistorical: false,
          remark: null,
          voucherFileId: null,
          voucherFileName: null,
          recordedByName: "张三",
          recordedAt: "2026-12-01T08:00:00.000Z"
        }
      ],
      payments: [
        {
          id: "pay-1",
          ownerName: "甲方业主",
          periodLabel: "收款1期",
          paidAt: "2026-12-05",
          amountYuan: "400.00",
          status: "confirmed",
          isHistorical: false,
          remark: null,
          voucherFileId: null,
          voucherFileName: null,
          recordedByName: "张三",
          recordedAt: "2026-12-05T08:00:00.000Z"
        }
      ]
    });

    const scope = effectScope();
    const vm = scope.run(() => {
      const setup = OwnerSettlementPaymentPage.setup as unknown as (
        props: Record<string, never>,
        ctx: { expose: () => void; attrs: Record<string, never>; slots: Record<string, never>; emit: () => void }
      ) => {
        focusRecordId: Ref<string>;
        activeTab: Ref<string>;
        loadOverview: (projectId?: string) => Promise<void>;
      };
      return setup({}, { expose: () => undefined, attrs: {}, slots: {}, emit: () => undefined });
    })!;

    try {
      vm.activeTab.value = "payments";
      await vm.loadOverview("proj-1");
      await nextTick();
      expect(vm.focusRecordId.value).toBe("set-2");
      expect(vm.activeTab.value).toBe("settlements");

      runtime.route.query.recordId = "pay-1";
      await nextTick();
      expect(vm.activeTab.value).toBe("payments");
    } finally {
      scope.stop();
    }
  });

  it("7. FundsWorkbenchPage resolves both ?projectId= and legacy ?project= queries and reacts to route changes", async () => {
    resetRouteQuery({ projectId: "proj-canonical", project: "proj-legacy" });
    const scope = effectScope();
    const vm = scope.run(() => {
      const setup = FundsWorkbenchPage.setup as unknown as (
        props: Record<string, never>,
        ctx: { expose: () => void; attrs: Record<string, never>; slots: Record<string, never>; emit: () => void }
      ) => {
        selectedProjectId: Ref<string>;
        page: Ref<number>;
      };
      return setup({}, { expose: () => undefined, attrs: {}, slots: {}, emit: () => undefined });
    })!;

    try {
      expect(vm.selectedProjectId.value).toBe("proj-canonical");
      vm.page.value = 3;

      delete runtime.route.query.projectId;
      runtime.route.query.project = "proj-legacy-2";
      await nextTick();
      expect(vm.selectedProjectId.value).toBe("proj-legacy-2");
      expect(vm.page.value).toBe(1);

      runtime.route.query.projectId = "proj-new";
      await nextTick();
      expect(vm.selectedProjectId.value).toBe("proj-new");
    } finally {
      scope.stop();
    }
  });
});
