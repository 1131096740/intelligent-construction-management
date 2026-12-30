import type { RoleKey } from "@jiangkong/shared-domain";
import { createSSRApp, defineComponent, effectScope, h, nextTick, reactive, type Ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import { webAdminRoutes } from "../../routes/route-records";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import type { ContractWorkbenchUnifiedRow } from "../../api/contract-core.api";

const runtime = vi.hoisted(() => ({
  mountedHooks: [] as Array<() => unknown>,
  fetchContractWorkbenchUnified: vi.fn(),
  fetchContractLedgerCrossCounts: vi.fn(),
  exportContractWorkbenchUnified: vi.fn(),
  fetchContractLifecycleLedger: vi.fn(),
  fetchContractLegacyDebtOffsets: vi.fn(),
  fetchContractRelationshipLedger: vi.fn(),
  exportContractRelationshipLedger: vi.fn(),
  fetchContractClassificationPreflight: vi.fn(),
  fetchProjects: vi.fn(),
  fetchActiveCompanyEntities: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  saveBlob: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn()
}));

const routeState = reactive<{
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  hash: string;
}>({
  path: "/合同工作台",
  params: {},
  query: {},
  hash: ""
});

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (fn: () => unknown) => {
      runtime.mountedHooks.push(fn);
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => routeState,
    useRouter: () => ({
      push: runtime.routerPush,
      replace: runtime.routerReplace,
      resolve: (to: unknown) => ({ href: typeof to === "string" ? to : "/resolved" })
    })
  };
});

vi.mock("../../api/core-flow-read.api", () => ({
  fetchContractWorkbenchUnified: runtime.fetchContractWorkbenchUnified,
  fetchContractLedgerCrossCounts: runtime.fetchContractLedgerCrossCounts,
  exportContractWorkbenchUnified: runtime.exportContractWorkbenchUnified,
  fetchContractLifecycleLedger: runtime.fetchContractLifecycleLedger,
  fetchContractLegacyDebtOffsets: runtime.fetchContractLegacyDebtOffsets,
  fetchProjects: runtime.fetchProjects,
  saveBlob: runtime.saveBlob
}));

vi.mock("../../api/contract-relationship-ledger.api", () => ({
  fetchContractRelationshipLedger: runtime.fetchContractRelationshipLedger,
  exportContractRelationshipLedger: runtime.exportContractRelationshipLedger,
  fetchContractClassificationPreflight: runtime.fetchContractClassificationPreflight
}));

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: runtime.fetchActiveCompanyEntities
}));

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...actual,
    fetchProjectOperatingProfile: runtime.fetchProjectOperatingProfile
  };
});

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn()
  }
}));

vi.mock("../../components/ContractEconomicReviewPanel.vue", () => ({
  default: defineComponent({
    name: "ContractEconomicReviewPanel",
    props: {
      projectId: { type: String, default: "" },
      focusReviewId: { type: String, default: "" }
    },
    render() {
      return h("div", {
        "data-testid": "stub-economic-review",
        "data-project-id": this.projectId,
        "data-focus-review-id": this.focusReviewId
      });
    }
  })
}));

vi.mock("./components/ContractEndedRetentionPanel.vue", () => ({
  default: defineComponent({
    name: "ContractEndedRetentionPanel",
    render: () => h("div", { "data-testid": "stub-ended-retention" })
  })
}));

import ContractListPage from "./ContractListPage.vue";
import FullContractLedgerPanel from "./components/FullContractLedgerPanel.vue";
import ContractSpecialReviewPanel from "./components/ContractSpecialReviewPanel.vue";

function createStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () =>
        h(tag, { "data-stub": name, ...attrs }, [
          slots.default?.(),
          slots.suffix?.(),
          ...(name === "TTable" ? [] : [slots.operation?.()])
        ]);
    }
  });
}

function setupAuth(roleKeys: RoleKey[], globalRoleKeys: RoleKey[] = []) {
  const registry = createStoreRegistry();
  setActiveStoreRegistry(registry);
  const auth = useAuthStore();
  auth.user = {
    id: "user-plan-b-test",
    name: "测试账号",
    phone: null,
    mustChangePassword: false,
    roleKeys,
    globalRoleKeys
  };
  return registry;
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function runSetup<T>(component: unknown, props: Record<string, unknown> = {}) {
  const scope = effectScope();
  const setupFn = (
    component as {
      setup: (p: Record<string, unknown>, ctx: { emit: () => void; expose: () => void }) => T;
    }
  ).setup;
  const vm = scope.run(() =>
    setupFn(props, { emit: () => undefined, expose: () => undefined })
  )!;
  return { scope, vm };
}

function sampleUnifiedRow(overrides: Partial<ContractWorkbenchUnifiedRow> = {}): ContractWorkbenchUnifiedRow {
  return {
    rowKey: "contract:c-1:v-2",
    recordKind: "contract_version",
    contractId: "c-1",
    entityId: "v-2",
    relationship: "inside",
    relationshipLabel: "表内合同",
    sourceMode: "supplement_change",
    sourceModeLabel: "补充变更",
    code: "HT-2026-001",
    name: "钢筋采购合同",
    versionNo: 2,
    isSupplementOrChange: true,
    projectId: "proj-1",
    projectName: "测试项目A",
    partyAName: "我方公司A",
    partyBName: "钢材供应商",
    amountYuan: "120000.00",
    amountDisplay: "¥120,000.00",
    status: "in_approval",
    statusLabel: "审批中",
    bucket: "in_progress",
    stage: "in_approval",
    currentHandlerLabel: "项目经理",
    isMyTurn: false,
    returnReason: null,
    ownerUserId: "u-1",
    ownerName: "合同员甲",
    createdAt: "2026-12-28T01:00:00.000Z",
    updatedAt: "2026-12-29T02:00:00.000Z",
    targetPath: "/合同管理/c-1",
    primaryActionLabel: "查看详情",
    canDeleteDraft: false,
    canInitiatePayment: false,
    ...overrides
  };
}

describe("Plan B Phase 1: Contract Workbench vs Formal Contract Ledger & Special Review", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtime.mountedHooks.length = 0;
    routeState.path = "/合同工作台";
    routeState.params = {};
    routeState.query = {};
    routeState.hash = "";
    runtime.fetchProjects.mockResolvedValue([
      { id: "proj-1", code: "PRJ-01", name: "测试项目A" },
      { id: "proj-2", code: "PRJ-02", name: "自营示范项目" }
    ]);
    runtime.fetchActiveCompanyEntities.mockResolvedValue([
      { id: "comp-1", name: "我方一公司" }
    ]);
    runtime.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "proj-1",
      contractingMode: "external_construction_enterprise",
      constructionEnterprise: { name: "挂靠施工企业A" },
      generalContractorCompany: null,
      participatingCompanies: []
    });
    runtime.fetchContractLegacyDebtOffsets.mockResolvedValue({
      summary: { pendingCount: 0 },
      items: []
    });
    runtime.fetchContractWorkbenchUnified.mockResolvedValue({
      items: [sampleUnifiedRow()],
      meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      viewCounts: { in_progress: 3, my_drafts: 2, returned_for_revision: 1, ended: 4 },
      stageCounts: {
        in_approval: 1,
        pending_seal: 1,
        pending_archive_upload: 1,
        pending_archive_confirm_or_confirm: 0,
        returned_for_revision: 1
      },
      effectiveCrossCount: {
        effectiveTotal: 12,
        effectiveByCategory: { inside: 6, outside: 3, upward: 2, owner: 1 },
        unclassifiedCount: 0
      }
    });
    runtime.fetchContractLedgerCrossCounts.mockResolvedValue({
      effectiveTotal: 5,
      effectiveByCategory: { inside: 2, outside: 1, upward: 1, owner: 0 },
      unclassifiedCount: 1,
      inProgressTotal: 3,
      inProgressByCategory: { inside: 1, outside: 1, upward: 1, owner: 0 }
    });
    runtime.fetchContractRelationshipLedger.mockResolvedValue({
      readAt: "2026-12-30T00:00:00.000Z",
      companies: [{ id: "comp-1", name: "我方一公司" }],
      rows: [
        {
          id: "ver-inside-1",
          contractId: "contract-real-1",
          projectId: "proj-1",
          projectName: "测试项目A",
          section: "contracts",
          relationship: "inside",
          relationshipLabel: "表内合同",
          reference: "BN-001",
          name: "表内钢筋合同",
          signingParty: "我方一公司",
          counterparty: "下游钢材商",
          companyEntityId: "comp-1",
          actualPayer: null,
          amountCents: "5000000",
          amountLabel: "合同金额",
          occurredAt: "2026-12-01T00:00:00.000Z",
          statusLabel: "已生效",
          accountingEffect: "仅合同承诺",
          detailPath: "/合同管理/contract-real-1",
          sourceMode: "approved_new_contract"
        },
        {
          id: "aff-fact-1",
          projectId: "proj-1",
          projectName: "测试项目A",
          section: "contracts",
          relationship: "outside",
          relationshipLabel: "表外合同",
          reference: "BW-001",
          name: "表外劳务合同",
          signingParty: "挂靠施工企业A",
          counterparty: "劳务班组",
          companyEntityId: null,
          actualPayer: null,
          amountCents: "2000000",
          amountLabel: "合同金额",
          occurredAt: "2026-12-02T00:00:00.000Z",
          statusLabel: "已生效",
          accountingEffect: "仅合同承诺",
          detailPath: "/合同工作台/已签补录?type=outside&projectId=proj-1",
          sourceMode: "post_sign_record"
        },
        {
          id: "up-1",
          projectId: "proj-1",
          projectName: "测试项目A",
          section: "contracts",
          relationship: "upward",
          relationshipLabel: "对上合同",
          reference: "DS-001",
          name: "对上分包合同",
          signingParty: "挂靠施工企业A",
          counterparty: "我方一公司",
          companyEntityId: "comp-1",
          actualPayer: null,
          amountCents: "8000000",
          amountLabel: "合同金额",
          occurredAt: "2026-12-03T00:00:00.000Z",
          statusLabel: "已生效",
          accountingEffect: "对上往来依据",
          detailPath: "/合同工作台/已签补录?type=upward&projectId=proj-1",
          sourceMode: "post_sign_record"
        },
        {
          id: "owner-1",
          projectId: "proj-1",
          projectName: "测试项目A",
          section: "contracts",
          relationship: "owner",
          relationshipLabel: "业主主合同",
          reference: "YZ-001",
          name: "总包主合同",
          signingParty: "业主甲方",
          counterparty: "挂靠施工企业A",
          companyEntityId: null,
          actualPayer: null,
          amountCents: "20000000",
          amountLabel: "有效总包额",
          occurredAt: "2026-12-04T00:00:00.000Z",
          statusLabel: "已生效",
          accountingEffect: "业主合同依据",
          detailPath: "/合同工作台/已签补录?type=owner&projectId=proj-1",
          sourceMode: "post_sign_record"
        },
        {
          id: "uncls-1",
          projectId: "proj-1",
          projectName: "测试项目A",
          section: "contracts",
          relationship: "unclassified",
          relationshipLabel: "待确认分类",
          reference: "UNK-001",
          name: "待核对旧合同",
          signingParty: "挂靠施工企业A",
          counterparty: "待核对单位",
          companyEntityId: null,
          actualPayer: null,
          amountCents: null,
          amountLabel: "合同金额",
          occurredAt: "2026-12-05T00:00:00.000Z",
          statusLabel: "已确认",
          accountingEffect: "存在旧对上关联，待核对",
          detailPath: "/合同工作台/已签补录?type=outside&projectId=proj-1",
          sourceMode: "post_sign_record"
        }
      ],
      totals: [
        { relationship: "inside", label: "表内合同", knownAmountCents: "5000000", unknownAmountCount: 0, count: 1 },
        { relationship: "outside", label: "表外合同", knownAmountCents: "2000000", unknownAmountCount: 0, count: 1 },
        { relationship: "upward", label: "对上合同", knownAmountCents: "8000000", unknownAmountCount: 0, count: 1 },
        { relationship: "owner", label: "业主主合同", knownAmountCents: "20000000", unknownAmountCount: 0, count: 1 },
        { relationship: "unclassified", label: "待确认分类", knownAmountCents: "0", unknownAmountCount: 1, count: 1 }
      ],
      notice: ""
    });
    runtime.fetchContractLifecycleLedger.mockResolvedValue({
      rows: [
        {
          id: "emp-c-1",
          contractNo: "HT-EMP-001",
          name: "员工摘要可见合同",
          project: "测试项目A",
          counterparty: "供应商甲",
          typePricing: "材料采购合同",
          contractRelationshipLabel: "表内合同",
          currentNode: "已生效",
          nodeTone: "success",
          amount: "",
          version: "v1",
          ownerDepartment: "",
          pendingOwner: "",
          stalledFor: "",
          returnReason: "",
          nextAction: "",
          updatedAt: "2026-12-01"
        }
      ],
      summary: { formal_ledger: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 }
    });
  });

  it("1. ContractListPage renders single unified table with 4 tabs, compact stage pills, cross-link bar, and draft delete gate", async () => {
    setupAuth(["contract_staff"], ["contract_staff"]);
    const { scope, vm } = runSetup<{
      workbenchTabs: Ref<Array<{ value: string; label: string; count?: number }>>;
      stageSummaryPills: Ref<Array<{ key: string; label: string; count: number; active: boolean }>>;
      effectiveCrossCount: Ref<{ effectiveTotal: number }>;
      activeTab: Ref<string>;
      serverFilters: { stage: string; projectId: string };
      handleStagePillClick: (key: string) => void;
      showDeleteDraftAction: (row: ContractWorkbenchUnifiedRow) => boolean;
      resolvedUnifiedActionLabel: (row: ContractWorkbenchUnifiedRow) => string;
      formalLedgerRouteLocation: Ref<{ path: string; query?: Record<string, string> }>;
    }>(ContractListPage, { formalLedgerOnly: false });

    for (const hook of runtime.mountedHooks) await hook();
    await flush();

    expect(runtime.fetchContractWorkbenchUnified).toHaveBeenCalledWith(
      expect.objectContaining({ view: "in_progress", page: 1, pageSize: 20 })
    );
    expect(vm.workbenchTabs.value.map((t) => [t.value, t.count])).toEqual([
      ["in_progress", 3],
      ["my_drafts", 2],
      ["returned_for_revision", 1],
      ["ended", 4]
    ]);
    expect(vm.stageSummaryPills.value.map((p) => [p.key, p.count])).toEqual([
      ["in_approval", 1],
      ["pending_seal", 1],
      ["pending_archive_upload", 1],
      ["pending_archive_confirm_or_confirm", 0]
    ]);
    expect(vm.effectiveCrossCount.value.effectiveTotal).toBe(12);

    // Clicking stage pill filters in_progress + stage; switching tab to returned_for_revision clears stage
    vm.handleStagePillClick("pending_seal");
    await flush();
    expect(vm.activeTab.value).toBe("in_progress");
    expect(vm.serverFilters.stage).toBe("pending_seal");
    expect(runtime.fetchContractWorkbenchUnified).toHaveBeenLastCalledWith(
      expect.objectContaining({ view: "in_progress", stage: "pending_seal" })
    );

    vm.activeTab.value = "returned_for_revision";
    await flush();
    expect(vm.activeTab.value).toBe("returned_for_revision");
    expect(vm.serverFilters.stage).toBe("");

    // Project filter propagates to formal ledger cross-link
    vm.serverFilters.projectId = "proj-1";
    await flush();
    expect(vm.formalLedgerRouteLocation.value).toEqual({
      path: "/合同台账",
      query: { projectId: "proj-1" }
    });

    // Draft delete guard honors canDeleteDraft only in my_drafts tab (B17/B20)
    vm.activeTab.value = "my_drafts";
    expect(vm.showDeleteDraftAction(sampleUnifiedRow({ canDeleteDraft: true, primaryActionLabel: "继续编辑" }))).toBe(true);
    expect(vm.showDeleteDraftAction(sampleUnifiedRow({ canDeleteDraft: false, primaryActionLabel: "继续编辑" }))).toBe(false);
    // Read-only / backend primaryActionLabel fallback never invents post-approval verbs (B19)
    expect(vm.resolvedUnifiedActionLabel(sampleUnifiedRow({ primaryActionLabel: "" }))).toBe("查看详情");

    scope.stop();
  });

  it("2. ContractListPage hides my_drafts for read-only roles and redirects legacy ?ledgerSection=contracts&reviewId= links to /合同工作台/专项核对", async () => {
    setupAuth(["finance_accountant"], ["finance_accountant"]);
    routeState.query = {
      ledgerSection: "contracts",
      projectId: "proj-1",
      reviewId: "rev-88"
    };
    const { scope, vm } = runSetup<{
      workbenchTabs: Ref<Array<{ value: string }>>;
    }>(ContractListPage, { formalLedgerOnly: false });

    for (const hook of runtime.mountedHooks) await hook();
    await flush();

    expect(vm.workbenchTabs.value.map((t) => t.value)).toEqual([
      "in_progress",
      "returned_for_revision",
      "ended"
    ]);
    expect(runtime.routerReplace).toHaveBeenCalledWith({
      path: "/合同工作台/专项核对",
      query: { projectId: "proj-1", reviewId: "rev-88" }
    });
    expect(runtime.fetchContractWorkbenchUnified).not.toHaveBeenCalled();
    scope.stop();
  });

  it("3. ContractListPage preserves employee masked 7-field summary fallback on /合同台账", async () => {
    setupAuth(["employee"], []);
    const { scope, vm } = runSetup<{
      showFullFormalLedger: Ref<boolean>;
      isEmployeeFormalSummary: Ref<boolean>;
      employeeRows: Ref<Array<{ contractNo: string }>>;
    }>(ContractListPage, { formalLedgerOnly: true });

    for (const hook of runtime.mountedHooks) await hook();
    await flush();

    expect(vm.showFullFormalLedger.value).toBe(false);
    expect(vm.isEmployeeFormalSummary.value).toBe(true);
    expect(runtime.fetchContractLifecycleLedger).toHaveBeenCalledWith(
      "formal_ledger",
      1,
      20,
      expect.objectContaining({ scope: "formal_ledger" })
    );
    expect(vm.employeeRows.value).toHaveLength(1);
    expect(vm.employeeRows.value[0]?.contractNo).toBe("HT-EMP-001");
    scope.stop();
  });

  it("4. FullContractLedgerPanel reconciles 4 cards + unclassified alert, syncs cross-counts & advanced filters, and fixes B16/B19 row actions", async () => {
    setupAuth(["contract_staff"], ["contract_staff"]);
    const { scope, vm } = runSetup<{
      subtotalCards: Ref<Array<{ key: string; count: number }>>;
      unclassifiedCount: Ref<number>;
      displayedRows: Ref<Array<{ id: string; relationship: string; contractId?: string | null }>>;
      inProgressTotalDisplay: Ref<number>;
      filters: { relationship: string; companyEntityId: string; asOf: string; projectId: string; keyword: string };
      toggleUnclassifiedFilter: () => void;
      loadLedger: () => Promise<void>;
      exportFilteredLedger: () => Promise<void>;
      canInitiatePaymentRow: (row: unknown) => boolean;
      paymentWorkbenchRoute: (row: unknown) => { path: string; query: Record<string, string> };
      canOpenSignedChangeRow: (row: unknown) => boolean;
      rowDetailTarget: (row: unknown) => string | null;
    }>(FullContractLedgerPanel, { canExportLedger: true });

    for (const hook of runtime.mountedHooks) await hook();
    await flush();

    expect(runtime.fetchContractLedgerCrossCounts).toHaveBeenCalled();
    expect(vm.inProgressTotalDisplay.value).toBe(3);

    // 4 cards sum (1+1+1+1=4) + unclassifiedCount (1) === total rows (5)
    const fourCardSum = vm.subtotalCards.value.reduce((acc, card) => acc + card.count, 0);
    expect(fourCardSum).toBe(4);
    expect(vm.unclassifiedCount.value).toBe(1);
    expect(fourCardSum + vm.unclassifiedCount.value).toBe(vm.displayedRows.value.length);

    const [insideRow, outsideRow, upwardRow, ownerRow, unclassifiedRow] = vm.displayedRows.value;

    // B16: 发起付款 only for inside/outside with payment.create role, and uses authoritative contractId (NEVER versionId!)
    expect(vm.canInitiatePaymentRow(insideRow)).toBe(true);
    expect(vm.paymentWorkbenchRoute(insideRow)).toEqual({
      path: "/付款工作台/新建",
      query: { project: "proj-1", contract: "contract-real-1" }
    });
    expect(vm.canInitiatePaymentRow(outsideRow)).toBe(true);
    expect(vm.paymentWorkbenchRoute(outsideRow)).toEqual({
      path: "/付款工作台/新建",
      query: { project: "proj-1", contract: "aff-fact-1" }
    });
    expect(vm.canInitiatePaymentRow(upwardRow)).toBe(false);
    expect(vm.canInitiatePaymentRow(ownerRow)).toBe(false);
    expect(vm.canInitiatePaymentRow(unclassifiedRow)).toBe(false);

    // CON-19: 补充/变更 only for effective inside contracts with contract.create role
    expect(vm.canOpenSignedChangeRow(insideRow)).toBe(true);
    expect(vm.canOpenSignedChangeRow(outsideRow)).toBe(false);
    expect(vm.canOpenSignedChangeRow(ownerRow)).toBe(false);

    // Clicking unclassified alert narrows table AND passes relationship + companyEntityId + asOf to export
    vm.toggleUnclassifiedFilter();
    expect(vm.filters.relationship).toBe("unclassified");
    expect(vm.displayedRows.value).toHaveLength(1);
    expect(vm.displayedRows.value[0]?.id).toBe("uncls-1");

    vm.filters.companyEntityId = "comp-1";
    vm.filters.asOf = "2026-12-20";
    vm.filters.keyword = "幕墙";
    await vm.loadLedger();
    // Unsubmitted keyword edit must not replace the applied export snapshot
    vm.filters.keyword = "未提交的新词";
    runtime.exportContractRelationshipLedger.mockResolvedValueOnce(new Blob(["ok"]));
    await vm.exportFilteredLedger();
    expect(runtime.exportContractRelationshipLedger).toHaveBeenCalledWith(
      expect.objectContaining({
        section: "contracts",
        relationship: "unclassified",
        companyEntityId: "comp-1",
        asOf: "2026-12-20",
        keyword: "幕墙"
      })
    );
    scope.stop();
  });

  it("5. FullContractLedgerPanel blocks 发起付款 for roles without payment.create and eliminates B19 dead links for non-overview roles", async () => {
    // 5a. finance_accountant lacks payment.create & contract.create -> no 发起付款 or 补充/变更
    setupAuth(["finance_accountant"], ["finance_accountant"]);
    const { scope: accScope, vm: accVm } = runSetup<{
      displayedRows: Ref<Array<Record<string, unknown>>>;
      canInitiatePaymentRow: (row: unknown) => boolean;
      canOpenSignedChangeRow: (row: unknown) => boolean;
    }>(FullContractLedgerPanel, { canExportLedger: true });

    for (const hook of runtime.mountedHooks) await hook();
    await flush();

    const [accInside, accOutside] = accVm.displayedRows.value;
    expect(accVm.canInitiatePaymentRow(accInside)).toBe(false);
    expect(accVm.canInitiatePaymentRow(accOutside)).toBe(false);
    expect(accVm.canOpenSignedChangeRow(accInside)).toBe(false);
    accScope.stop();

    // 5b. engineering_director lacks signed_contract_record & /项目经营 -> B19 never returns dead "/合同台账"
    runtime.mountedHooks.length = 0;
    setupAuth(["engineering_director"], []);
    const { scope, vm } = runSetup<{
      displayedRows: Ref<Array<Record<string, unknown>>>;
      canOpenSignedChangeRow: (row: unknown) => boolean;
      rowDetailTarget: (row: unknown) => string | null;
    }>(FullContractLedgerPanel, { canExportLedger: false });

    for (const hook of runtime.mountedHooks) await hook();
    await flush();

    const [insideRow, outsideRow, upwardRow, ownerRow] = vm.displayedRows.value;
    expect(vm.canOpenSignedChangeRow(insideRow)).toBe(false);

    // B19: never returns dead link "/合同台账"
    expect(vm.rowDetailTarget(insideRow)).toBe("/合同管理/contract-real-1");
    expect(vm.rowDetailTarget(ownerRow)).toBe("/合同工作台/已签补录?type=owner&projectId=proj-1");
    // For signed-record outside/upward without approvalApplicationId, engineering_director gets null (opens readonly summary dialog, NOT dead "/合同台账"!)
    expect(vm.rowDetailTarget(outsideRow)).toBeNull();
    expect(vm.rowDetailTarget(upwardRow)).toBeNull();
    scope.stop();
  });

  it("6. /合同工作台/专项核对 route is registered before :contractId, reachable by contract_staff & budget_staff, and gates history preflight to 7 roles", async () => {
    const adminChildren = webAdminRoutes.find((r) => r.path === "/")?.children ?? [];
    const specialIndex = adminChildren.findIndex((r) => r.path === "合同工作台/专项核对");
    const dynamicIndex = adminChildren.findIndex((r) => r.path === "合同工作台/:contractId");
    expect(specialIndex).toBeGreaterThan(-1);
    expect(dynamicIndex).toBeGreaterThan(specialIndex);

    const specialRoute = adminChildren[specialIndex]!;
    const requiredRoles = (specialRoute.meta?.requiredRoleKeys ?? []) as string[];
    expect(specialRoute.meta?.activeNavigationPath).toBe("/合同工作台");
    expect(requiredRoles).toContain("contract_staff");
    expect(requiredRoles).toContain("budget_staff");
    expect(requiredRoles).toContain("contract_director");
    expect(requiredRoles).not.toContain("employee");
    expect(requiredRoles).not.toContain("super_admin");

    // Verify SSR rendering for budget_staff: sees economic review panel with forwarded projectId & reviewId, NO preflight button
    routeState.path = "/合同工作台/专项核对";
    routeState.query = { projectId: "proj-1", reviewId: "rev-42" };
    const registry = setupAuth(["budget_staff"], []);
    const router = createRouter({ history: createMemoryHistory(), routes: webAdminRoutes });
    const app = createSSRApp({ render: () => h(ContractSpecialReviewPanel) });
    app.use(registry);
    app.use(router);
    for (const name of ["TAlert", "TButton", "TCard", "TSelect", "TTag"]) {
      app.component(name, createStub(name, name === "TButton" ? "button" : "div"));
    }
    const staffHtml = await renderToString(app);
    expect(staffHtml).toContain("stub-economic-review");
    expect(staffHtml).toContain('data-project-id="proj-1"');
    expect(staffHtml).toContain('data-focus-review-id="rev-42"');
    expect(staffHtml).not.toContain("special-review-preflight-btn");

    // Verify contract_director sees preflight button too
    const dirRegistry = setupAuth(["contract_director"], ["contract_director"]);
    const dirApp = createSSRApp({ render: () => h(ContractSpecialReviewPanel) });
    dirApp.use(dirRegistry);
    dirApp.use(router);
    for (const name of ["TAlert", "TButton", "TCard", "TSelect", "TTag"]) {
      dirApp.component(name, createStub(name, name === "TButton" ? "button" : "div"));
    }
    const directorHtml = await renderToString(dirApp);
    expect(directorHtml).toContain("stub-economic-review");
    expect(directorHtml).toContain("special-review-preflight-btn");
  });

  it("7. ContractListPage safely handles partial/empty workbench-unified response and reloads when self-operated project clears outside filter", async () => {
    setupAuth(["contract_staff"], ["contract_staff"]);
    runtime.fetchContractWorkbenchUnified.mockResolvedValueOnce({} as unknown as Record<string, unknown>);
    runtime.fetchProjectOperatingProfile.mockResolvedValueOnce({
      projectId: "proj-self",
      contractingMode: "self_operated"
    });

    const { scope, vm } = runSetup<{
      unifiedRows: Ref<Array<Record<string, unknown>>>;
      effectiveCrossCount: Ref<{ effectiveTotal: number }>;
      serverFilters: { projectId: string; relationship: string };
      openUnifiedReadonlySummary: (row: Record<string, unknown>) => void;
      readonlySummaryVisible: Ref<boolean>;
      hasUnifiedTargetPath: (row: Record<string, unknown>) => boolean;
    }>(ContractListPage, { formalLedgerOnly: false });

    for (const hook of runtime.mountedHooks) await hook();
    await flush();

    // Empty/partial response never throws and falls back cleanly to zeroed state
    expect(vm.unifiedRows.value).toEqual([]);
    expect(vm.effectiveCrossCount.value.effectiveTotal).toBe(0);

    // Row without targetPath (e.g. budget_staff viewing affiliate pending row) uses readonly summary dialog, not dead link
    const restrictedRow = {
      rowKey: "affiliate_contract_fact:af-1",
      contractId: null,
      targetPath: "",
      primaryActionLabel: "查看摘要"
    };
    expect(vm.hasUnifiedTargetPath(restrictedRow)).toBe(false);
    vm.openUnifiedReadonlySummary(restrictedRow);
    expect(vm.readonlySummaryVisible.value).toBe(true);

    // Switching to self-operated project while relationship="outside" clears relationship AND triggers reload
    const callsBefore = runtime.fetchContractWorkbenchUnified.mock.calls.length;
    vm.serverFilters.relationship = "outside";
    vm.serverFilters.projectId = "proj-self";
    await flush();
    expect(vm.serverFilters.relationship).toBe("");
    expect(runtime.fetchContractWorkbenchUnified.mock.calls.length).toBeGreaterThan(callsBefore);
    scope.stop();
  });

  it("8. ContractListPage preserves initial URL ?sort param, gates special_review dropdown to 11 authorized roles, and ContractSpecialReviewPanel skips fetchProjects when unauthorized", async () => {
    routeState.path = "/合同工作台";
    routeState.query = { view: "in_progress", sort: "amount:desc" };
    setupAuth(["material_staff"], []);
    const { scope: matScope, vm: matVm } = runSetup<{
      serverFilters: { sort: string };
      moreActionDropdownOptions: Ref<Array<{ value: string }>>;
    }>(ContractListPage, { formalLedgerOnly: false });

    for (const hook of runtime.mountedHooks) await hook();
    await flush();

    // URL ?sort=amount:desc must be preserved on initial mount
    expect(matVm.serverFilters.sort).toBe("amount:desc");
    expect(runtime.fetchContractWorkbenchUnified).toHaveBeenCalledWith(
      expect.objectContaining({ view: "in_progress", sort: "amount:desc" })
    );
    // Unauthorized role (material_staff) must NOT see special_review in More dropdown
    expect(matVm.moreActionDropdownOptions.value.some((item) => item.value === "special_review")).toBe(false);
    matScope.stop();

    // Authorized role (budget_staff) sees special_review
    runtime.mountedHooks.length = 0;
    routeState.query = {};
    setupAuth(["budget_staff"], []);
    const { scope: budScope, vm: budVm } = runSetup<{
      moreActionDropdownOptions: Ref<Array<{ value: string }>>;
    }>(ContractListPage, { formalLedgerOnly: false });
    expect(budVm.moreActionDropdownOptions.value.some((item) => item.value === "special_review")).toBe(true);
    budScope.stop();

    // Unauthorized role landing directly on ContractSpecialReviewPanel must not call fetchProjects()
    runtime.mountedHooks.length = 0;
    runtime.fetchProjects.mockClear();
    setupAuth(["material_staff"], []);
    const { scope: reviewScope } = runSetup(ContractSpecialReviewPanel);
    for (const hook of runtime.mountedHooks) await hook();
    await flush();
    expect(runtime.fetchProjects).not.toHaveBeenCalled();
    reviewScope.stop();
  });
});
