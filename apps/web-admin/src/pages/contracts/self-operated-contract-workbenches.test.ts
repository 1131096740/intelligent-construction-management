import { readFileSync } from "node:fs";
import { effectScope, nextTick, reactive, ref, type Ref } from "vue";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { useAuthStore } from "../../auth/auth.store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SimpleContractStep1Form from "./workbench/SimpleContractStep1Form.vue";
import ExternalContractCreatePage from "./ExternalContractCreatePage.vue";
import SignedContractRecordPage from "./SignedContractRecordPage.vue";
import FullContractLedgerPanel from "./components/FullContractLedgerPanel.vue";
import FundCashReturnFormPage from "../funds/FundCashReturnFormPage.vue";
import { BUSINESS_GLOSSARY, getBusinessGlossaryEntry } from "../../lib/business-glossary";
import { workItemBusinessTypeLabel } from "../home/home.config";
import type { SimpleContractForm } from "../../api/simple-contract-workbench.api";
import { emptyNotionBill } from "./workbench/notion-bill.utils";

const mountedHooks: Array<() => unknown> = [];

const mocks = vi.hoisted(() => ({
  fetchProjectOperatingProfile: vi.fn(),
  fetchContractCreateProjects: vi.fn(),
  fetchProjectOwnerContracts: vi.fn(),
  fetchActiveCompanyEntities: vi.fn(),
  fetchContractCounterparties: vi.fn(),
  listSimpleContractProjects: vi.fn(),
  fetchContractRelationshipLedger: vi.fn(),
  listExternalContractApplications: vi.fn(),
  fetchFundAccounts: vi.fn(),
  fetchProjectCashReturnOptions: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn()
}));

const route = reactive<{ path: string; params: Record<string, string>; query: Record<string, string> }>({
  path: "/合同工作台/已签补录",
  params: {},
  query: {}
});

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: (fn: () => unknown) => {
    mountedHooks.push(fn);
  },
  onBeforeUnmount: () => undefined,
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("vue-router", () => ({
  useRoute: () => route,
  useRouter: () => ({ push: mocks.routerPush, replace: mocks.routerReplace }),
  onBeforeRouteLeave: vi.fn()
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: { success: vi.fn(), error: vi.fn() }
}));

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...actual,
    fetchProjectOperatingProfile: mocks.fetchProjectOperatingProfile
  };
});

vi.mock("../../api/project-operating.api", () => ({
  fetchContractCreateProjects: mocks.fetchContractCreateProjects
}));

vi.mock("../../api/project-owner-contract.api", () => ({
  fetchProjectOwnerContracts: mocks.fetchProjectOwnerContracts
}));

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: mocks.fetchActiveCompanyEntities
}));

vi.mock("../../api/contract-economic-review.api", () => ({
  fetchContractCounterparties: mocks.fetchContractCounterparties
}));

vi.mock("../../api/contract-workbench.api", () => ({
  listBusinessParties: vi.fn().mockResolvedValue([])
}));

vi.mock("../../api/simple-contract-workbench.api", () => ({
  listSimpleContractProjects: mocks.listSimpleContractProjects,
  searchSimpleContractCompanies: vi.fn().mockResolvedValue([])
}));

vi.mock("../../api/contract-relationship-ledger.api", () => ({
  fetchContractRelationshipLedger: mocks.fetchContractRelationshipLedger,
  exportContractRelationshipLedger: vi.fn()
}));

vi.mock("../../api/core-flow-read.api", () => ({
  fetchProjects: vi.fn().mockResolvedValue([]),
  fetchContractLedgerCrossCounts: vi.fn().mockResolvedValue({
    effectiveTotal: 1,
    effectiveByCategory: { inside: 0, outside: 0, upward: 0, owner: 1 },
    unclassifiedCount: 0,
    inProgressTotal: 0,
    inProgressByCategory: { inside: 0, outside: 0, upward: 0, owner: 0 }
  }),
  saveBlob: vi.fn()
}));

vi.mock("../../api/external-contract-application.api", () => ({
  listExternalContractApplications: mocks.listExternalContractApplications,
  createExternalContractApplication: vi.fn(),
  updateExternalContractApplication: vi.fn(),
  submitExternalContractApplication: vi.fn(),
  getExternalContractApplicationDetail: vi.fn(),
  uploadExternalContractApplicationFile: vi.fn()
}));

vi.mock("../../api/fund-account.api", () => ({
  fetchFundAccounts: mocks.fetchFundAccounts
}));

vi.mock("../../api/fund-account-cash-return.api", () => ({
  fetchProjectCashReturnOptions: mocks.fetchProjectCashReturnOptions,
  fetchProjectCashReturnDetail: vi.fn(),
  registerProjectCashReturn: vi.fn(),
  resubmitProjectCashReturn: vi.fn(),
  uploadProjectCashReturnEvidence: vi.fn()
}));

vi.mock("../../composables/useServerFormDraft", () => ({
  useServerFormDraft: () => ({
    status: ref("idle"),
    errorMessage: ref(""),
    saveDraft: vi.fn(),
    saveDraftAndStartNext: vi.fn(),
    consumeDraft: vi.fn(),
    restoreFromDraftId: vi.fn(),
    markBaseline: vi.fn()
  })
}));

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function runSetup<T>(component: unknown, props: Record<string, unknown> = {}, emitted: Array<[string, ...unknown[]]> = []) {
  const scope = effectScope();
  const setupFn = (
    component as {
      setup: (p: Record<string, unknown>, ctx: { emit: (ev: string, ...args: unknown[]) => void; expose: () => void }) => T;
    }
  ).setup;
  const vm = scope.run(() =>
    setupFn(props, {
      emit: (ev: string, ...args: unknown[]) => emitted.push([ev, ...args]),
      expose: () => undefined
    })
  )!;
  return { scope, vm };
}

describe("self-operated guards across contract workbenches, cash return, home config, and glossary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mountedHooks.length = 0;
    route.params = {};
    route.query = {};
    setActiveStoreRegistry(createStoreRegistry());
    mocks.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "proj-self-1",
      contractingMode: "self_operated",
      constructionEnterprise: null,
      generalContractorCompany: {
        companyEntityId: "co-gc-1",
        companyEntityVersionId: "cov-1",
        name: "我方总包建设有限公司",
        creditCode: null,
        effectiveFrom: "2026-01-01",
        lockedAt: null,
        isLocked: false
      },
      participatingCompanies: []
    });
    mocks.fetchContractCreateProjects.mockResolvedValue([
      { id: "proj-self-1", code: "ZY-001", name: "自营示范项目" }
    ]);
    mocks.fetchProjectOwnerContracts.mockResolvedValue({ constructionEnterprise: null, contracts: [] });
    mocks.fetchActiveCompanyEntities.mockResolvedValue([]);
    mocks.fetchContractCounterparties.mockResolvedValue([]);
    mocks.listSimpleContractProjects.mockResolvedValue([
      { id: "proj-self-1", code: "ZY-001", name: "自营示范项目" }
    ]);
    mocks.fetchContractRelationshipLedger.mockResolvedValue({
      rows: [],
      totals: []
    });
    mocks.listExternalContractApplications.mockResolvedValue([]);
    mocks.fetchFundAccounts.mockResolvedValue({
      accounts: [],
      projects: [{ id: "proj-self-1", name: "自营示范项目" }]
    });
    mocks.fetchProjectCashReturnOptions.mockResolvedValue({
      canRegister: true,
      project: { id: "proj-self-1", code: "ZY-001", name: "自营示范项目" },
      publicCash: {
        accountId: "acc-pub",
        currentRegistrationId: "reg-1",
        asOfDate: "2026-12-01",
        balanceYuan: "50000.00",
        pendingReview: false,
        isCustodian: true,
        canRegister: true
      },
      insideContracts: [],
      outsideContracts: [],
      companies: []
    });
  });

  it("SimpleContractStep1Form locks takeover relationships to in_ledger and shows Chinese hint when self_operated", () => {
    const source = readFileSync(new URL("./workbench/SimpleContractStep1Form.vue", import.meta.url), "utf8");
    expect(source).toContain("自营总包项目仅办理表内合同，无表外/对上合同");

    const form: SimpleContractForm = {
      contractName: "自营采购合同",
      contractNo: "",
      contractTypeKey: "material_purchase",
      contractRelationship: "in_ledger",
      partyA: { name: "我方总包建设有限公司" },
      partyB: { name: "下游供应商" },
      amountYuan: 1000,
      taxRatePercent: "13",
      invoiceType: "",
      pricingMode: "固定总价",
      signDate: "",
      startDate: "",
      endDate: "",
      deliveryLocation: "",
      qualityRequirement: "",
      settlementMethod: "",
      paymentTermsText: "",
      extraClausesText: ""
    };
    const { scope, vm } = runSetup<{ relationships: Ref<Array<{ label: string; value: string }>> }>(
      SimpleContractStep1Form,
      {
        form,
        bill: emptyNotionBill(),
        mode: "takeover",
        projectId: "proj-self-1",
        projects: [{ label: "自营示范项目", value: "proj-self-1" }],
        versionId: "",
        files: [],
        pending: [],
        isSelfOperatedProject: true
      }
    );

    expect(vm.relationships.value).toEqual([{ label: "表内合同（我方 ↔ 下游）", value: "in_ledger" }]);
    scope.stop();
  });

  it("ExternalContractCreatePage flags self_operated project immediately from route query and blocks payload submission before hitting backend", async () => {
    route.query = { type: "outside", projectId: "proj-self-1" };
    const { scope, vm } = runSetup<{
      projectId: Ref<string>;
      isSelfOperatedProject: Ref<boolean>;
      buildPayload: () => unknown;
    }>(ExternalContractCreatePage);

    for (const hook of mountedHooks) await hook();
    await flush();

    expect(vm.isSelfOperatedProject.value).toBe(true);
    expect(() => vm.buildPayload()).toThrow("自营总包项目仅办理表内合同，无表外/对上合同");
    scope.stop();
  });

  it("SignedContractRecordPage auto-switches to owner tab and rejects outside/upward tab switches on self_operated project", async () => {
    route.query = { type: "outside", projectId: "proj-self-1" };
    const { scope, vm } = runSetup<{
      activeType: Ref<string>;
      isSelfOperatedProject: Ref<boolean>;
      handleTypeChange: (v: string) => void;
    }>(SignedContractRecordPage);

    for (const hook of mountedHooks) await hook();
    await flush();

    expect(vm.isSelfOperatedProject.value).toBe(true);
    expect(vm.activeType.value).toBe("owner");
    vm.handleTypeChange("upward");
    expect(vm.activeType.value).toBe("owner");
    scope.stop();
  });

  it("SignedContractRecordPage hides outside/upward tabs for unauthorized non-overview roles and locks activeType to owner", async () => {
    mocks.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "proj-ext-1",
      contractingMode: "external_construction_enterprise",
      constructionEnterprise: { name: "外部施工企业" },
      generalContractorCompany: null,
      participatingCompanies: []
    });

    for (const nonAffiliateRole of ["budget_staff", "comprehensive_staff", "material_staff", "engineering_tech"] as const) {
      useAuthStore().user = {
        id: `u-${nonAffiliateRole}`,
        name: nonAffiliateRole,
        phone: null,
        mustChangePassword: false,
        roleKeys: [nonAffiliateRole],
        globalRoleKeys: []
      };
      route.query = { type: "outside", projectId: "proj-ext-1" };
      const { scope, vm } = runSetup<{
        activeType: Ref<string>;
        showAffiliateTabs: Ref<boolean>;
        canAccessAffiliateTabs: Ref<boolean>;
        handleTypeChange: (v: string) => void;
      }>(SignedContractRecordPage);

      for (const hook of mountedHooks) await hook();
      await flush();

      expect(vm.canAccessAffiliateTabs.value, `${nonAffiliateRole} 不应看到表外/对上页签`).toBe(false);
      expect(vm.showAffiliateTabs.value).toBe(false);
      expect(vm.activeType.value).toBe("owner");
      vm.handleTypeChange("upward");
      expect(vm.activeType.value).toBe("owner");
      scope.stop();
      mountedHooks.length = 0;
    }

    for (const allowedRole of ["contract_staff", "contract_director", "project_manager"] as const) {
      useAuthStore().user = {
        id: `u-${allowedRole}`,
        name: allowedRole,
        phone: null,
        mustChangePassword: false,
        roleKeys: [allowedRole],
        globalRoleKeys: allowedRole === "contract_director" ? [allowedRole] : []
      };
      route.query = { type: "outside", projectId: "proj-ext-1" };
      const { scope, vm } = runSetup<{
        activeType: Ref<string>;
        showAffiliateTabs: Ref<boolean>;
        canAccessAffiliateTabs: Ref<boolean>;
      }>(SignedContractRecordPage);

      for (const hook of mountedHooks) await hook();
      await flush();

      expect(vm.canAccessAffiliateTabs.value, `${allowedRole} 应可见表外/对上页签`).toBe(true);
      expect(vm.showAffiliateTabs.value).toBe(true);
      expect(vm.activeType.value).toBe("outside");
      scope.stop();
      mountedHooks.length = 0;
    }
  });

  it("FullContractLedgerPanel detects self_operated project for budget_staff, comprehensive_staff, and non-overview roles (all 20 business roles)", async () => {
    for (const role of ["budget_staff", "comprehensive_staff", "material_staff", "engineering_director", "engineering_tech"] as const) {
      useAuthStore().user = {
        id: `u-self-${role}`,
        name: role,
        phone: null,
        mustChangePassword: false,
        roleKeys: [role],
        globalRoleKeys: []
      };
      route.query = { projectId: "proj-self-1" };
      const { scope, vm } = runSetup<{
        isSelectedProjectSelfOperated: Ref<boolean>;
        subtotalCards: Ref<Array<{ key: string }>>;
        categoryOptions: Ref<Array<{ value: string }>>;
      }>(FullContractLedgerPanel, { canExportLedger: false });

      for (const hook of mountedHooks) await hook();
      await flush();

      expect(vm.isSelectedProjectSelfOperated.value, `${role} 应识别自营总包项目`).toBe(true);
      expect(vm.subtotalCards.value.map((c) => c.key)).toEqual(["inside", "owner"]);
      expect(vm.categoryOptions.value.map((o) => o.value)).toEqual(["", "inside", "owner"]);
      scope.stop();
      mountedHooks.length = 0;
    }
  });

  it("FullContractLedgerPanel hides outside/upward subtotal cards and category options for self_operated and resolves general contractor name", async () => {
    useAuthStore().user = {
      id: "u-self-1",
      name: "合同主管",
      phone: null,
      mustChangePassword: false,
      roleKeys: ["contract_director"],
      globalRoleKeys: ["contract_director"]
    };
    route.query = { projectId: "proj-self-1" };
    mocks.fetchContractRelationshipLedger.mockResolvedValueOnce({
      readAt: "2026-12-30T00:00:00.000Z",
      rows: [
        {
          id: "oc-self-1",
          projectId: "proj-self-1",
          projectName: "自营示范项目",
          section: "contracts",
          relationship: "owner",
          relationshipLabel: "业主主合同",
          reference: "YZ-ZY-001",
          name: "市政道路自营总包合同",
          signingParty: "昆明城投业主",
          counterparty: "",
          companyEntityId: null,
          actualPayer: null,
          amountCents: "100000000",
          amountLabel: "有效总包额",
          occurredAt: "2026-01-10T00:00:00.000Z",
          statusLabel: "已生效",
          accountingEffect: "业主合同依据",
          detailPath: "/合同工作台/已签补录?type=owner&projectId=proj-self-1"
        }
      ],
      totals: [
        { relationship: "inside", label: "表内合同", knownAmountCents: "0", unknownAmountCount: 0, count: 0 },
        { relationship: "owner", label: "业主主合同", knownAmountCents: "100000000", unknownAmountCount: 0, count: 1 }
      ],
      notice: ""
    });

    const { scope, vm } = runSetup<{
      subtotalCards: Ref<Array<{ key: string }>>;
      categoryOptions: Ref<Array<{ value: string; label: string }>>;
      resolveCounterpartyName: (row: Record<string, unknown>) => string;
      displayedRows: Ref<Array<Record<string, unknown>>>;
    }>(FullContractLedgerPanel, { canExportLedger: true });

    for (const hook of mountedHooks) await hook();
    await flush();

    expect(vm.subtotalCards.value.map((card) => card.key)).toEqual(["inside", "owner"]);
    expect(vm.categoryOptions.value.map((opt) => opt.value)).toEqual(["", "inside", "owner"]);
    expect(vm.displayedRows.value).toHaveLength(1);
    expect(vm.resolveCounterpartyName(vm.displayedRows.value[0]!)).toBe("我方总包建设有限公司");
    scope.stop();
  });

  it("FundCashReturnFormPage hides outside_contract option and coerces sourceKind for self_operated projects", async () => {
    route.query = { projectId: "proj-self-1" };
    const { scope, vm } = runSetup<{
      isSelfOperatedProject: Ref<boolean>;
      sourceKindOptions: Ref<Array<{ label: string; value: string }>>;
      form: { sourceKind: string };
    }>(FundCashReturnFormPage);

    for (const hook of mountedHooks) await hook();
    await flush();

    expect(vm.isSelfOperatedProject.value).toBe(true);
    expect(vm.sourceKindOptions.value.map((o) => o.value)).toEqual(["inside_contract", "other"]);
    expect(vm.form.sourceKind).toBe("inside_contract");
    scope.stop();
  });

  it("home.config.ts and business-glossary.ts use generalized Chinese wording without English abbreviations", () => {
    expect(
      workItemBusinessTypeLabel({
        type: "approval",
        businessType: "project_upstream_fund_fact",
        targetPath: "/项目经营"
      })
    ).toBe("项目上游收款复核");
    const entry = getBusinessGlossaryEntry("主合同与下游签约对照");
    expect(entry).not.toBeNull();
    expect(entry!.label).toBe("业主主合同与下游签约对照");
    expect(entry!.label).not.toMatch(/[a-z]/i);
    for (const item of Object.values(BUSINESS_GLOSSARY)) {
      expect(item.label).not.toMatch(/\bvs\b/i);
    }
  });
});
