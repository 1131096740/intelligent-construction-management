import { effectScope, nextTick, reactive, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStoreRegistry, setActiveStoreRegistry } from "../../../stores/reactive-store";
import { useAuthStore } from "../../../auth/auth.store";

const mountedHooks: Array<() => unknown> = [];

const mocks = vi.hoisted(() => ({
  fetchContractRelationshipLedger: vi.fn(),
  listExternalContractApplications: vi.fn(),
  fetchVisibleOwnerContractsLedger: vi.fn(),
  fetchProjectOperatingProfile: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue")>();
  return {
    ...actual,
    onMounted: (fn: () => unknown) => {
      mountedHooks.push(fn);
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("../../../api/contract-relationship-ledger.api", () => ({
  fetchContractRelationshipLedger: (...args: unknown[]) =>
    mocks.fetchContractRelationshipLedger(...args)
}));

vi.mock("../../../api/external-contract-application.api", () => ({
  listExternalContractApplications: (...args: unknown[]) =>
    mocks.listExternalContractApplications(...args)
}));

vi.mock("../../../api/project-owner-contract.api", () => ({
  fetchVisibleOwnerContractsLedger: (...args: unknown[]) =>
    mocks.fetchVisibleOwnerContractsLedger(...args)
}));

vi.mock("../../../api/project-operating-profile.api", () => ({
  fetchProjectOperatingProfile: (...args: unknown[]) =>
    mocks.fetchProjectOperatingProfile(...args)
}));

import ContractWorkbenchClassificationHub from "./ContractWorkbenchClassificationHub.vue";

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ContractWorkbenchClassificationHub project filter & all-category view (Wave 4B Item 5)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mountedHooks.length = 0;
    const registry = createStoreRegistry();
    setActiveStoreRegistry(registry);
    const auth = useAuthStore();
    auth.user = {
      id: "u-1",
      name: "合同主管",
      roleKeys: ["contract_director"],
      globalRoleKeys: ["contract_director"]
    } as never;
  });

  it("passes selectedProjectId to all 3 APIs, scopes top 4 cards when project changes, and lists all 4 contract categories under 'all'", async () => {
    mocks.listExternalContractApplications.mockResolvedValue([
      {
        id: "app-out-1",
        applicationCode: "BW-2026-01",
        paperContractNumber: null,
        applicationType: "outside",
        projectId: "proj-1",
        projectName: "项目甲",
        contractName: "表外分包合同A",
        affiliateNameSnapshot: "挂靠施工企业",
        counterpartyName: "下游班组甲",
        companyEntityNameSnapshot: null,
        amountNature: "fixed",
        amountCents: "300000",
        status: "in_approval",
        applicantName: "李合同",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        materializedAffiliateFactId: null
      },
      {
        id: "app-out-other",
        applicationCode: "BW-2026-99",
        paperContractNumber: null,
        applicationType: "outside",
        projectId: "proj-2",
        projectName: "项目乙",
        contractName: "他项目表外合同",
        affiliateNameSnapshot: "挂靠施工企业",
        counterpartyName: "下游班组乙",
        companyEntityNameSnapshot: null,
        amountNature: "fixed",
        amountCents: "900000",
        status: "in_approval",
        applicantName: "王合同",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        materializedAffiliateFactId: null
      }
    ]);
    mocks.fetchContractRelationshipLedger.mockResolvedValue({
      rows: [
        {
          id: "in-1",
          relationship: "inside",
          projectId: "proj-1",
          projectName: "项目甲",
          reference: "BN-2026-01",
          name: "表内采购合同A",
          signingParty: "我方公司",
          counterparty: "钢材供应商",
          initiatorName: "张合同",
          createdAt: "2026-12-02T00:00:00.000Z",
          occurredAt: "2026-12-02T00:00:00.000Z",
          amountCents: "500000",
          amountYuan: "5,000.00",
          sourceMode: "approved_new_contract",
          statusLabel: "已生效",
          detailPath: "/合同工作台/in-1"
        },
        {
          id: "up-1",
          relationship: "upward",
          projectId: "proj-1",
          projectName: "项目甲",
          reference: "DS-2026-01",
          name: "对上分包合同A",
          signingParty: "挂靠施工企业",
          counterparty: "我方公司",
          initiatorName: "张合同",
          createdAt: "2026-12-03T00:00:00.000Z",
          occurredAt: "2026-12-03T00:00:00.000Z",
          amountCents: "800000",
          amountYuan: "8,000.00",
          sourceMode: "post_sign_record",
          statusLabel: "已生效",
          detailPath: "/合同工作台/已签补录?type=upward"
        },
        {
          id: "up-other",
          relationship: "upward",
          projectId: "proj-2",
          projectName: "项目乙",
          reference: "DS-2026-99",
          name: "他项目对上合同",
          signingParty: "挂靠施工企业",
          counterparty: "我方公司",
          initiatorName: "王合同",
          createdAt: "2026-12-03T00:00:00.000Z",
          occurredAt: "2026-12-03T00:00:00.000Z",
          amountCents: "9900000",
          amountYuan: "99,000.00",
          sourceMode: "post_sign_record",
          statusLabel: "已生效",
          detailPath: "/合同工作台/已签补录?type=upward"
        }
      ],
      totals: [
        { relationship: "inside", knownAmountCents: "500000", knownAmountYuan: "5,000.00" },
        { relationship: "upward", knownAmountCents: "10700000", knownAmountYuan: "107,000.00" }
      ]
    });
    mocks.fetchVisibleOwnerContractsLedger.mockResolvedValue({
      summary: { totalCount: 2, effectiveCount: 2, pendingConfirmCount: 0, effectiveFixedTotalCents: "20000000" },
      contracts: [
        {
          id: "oc-1",
          projectId: "proj-1",
          projectName: "项目甲",
          ownerName: "业主甲",
          contractName: "项目甲业主总包合同",
          contractCode: "YZ-2026-01",
          amountNature: "fixed",
          amountCents: "6000000",
          effectiveAmountCents: "6000000",
          affiliateNameSnapshot: "挂靠施工企业",
          recordedByName: "合同员甲",
          status: "effective",
          supplements: [],
          createdAt: "2026-12-04T00:00:00.000Z",
          updatedAt: "2026-12-04T00:00:00.000Z"
        },
        {
          id: "oc-2",
          projectId: "proj-2",
          projectName: "项目乙",
          ownerName: "业主乙",
          contractName: "项目乙业主总包合同",
          contractCode: "YZ-2026-99",
          amountNature: "fixed",
          amountCents: "14000000",
          effectiveAmountCents: "14000000",
          affiliateNameSnapshot: "挂靠施工企业",
          recordedByName: "合同员乙",
          status: "effective",
          supplements: [],
          createdAt: "2026-12-04T00:00:00.000Z",
          updatedAt: "2026-12-04T00:00:00.000Z"
        }
      ]
    });

    const props = reactive({
      selectedCategory: "all" as const,
      insideCount: 1,
      canManageContracts: true,
      selectedProjectId: "proj-1",
      isSelectedProjectSelfOperated: false
    });
    const scope = effectScope();
    const vm = scope.run(() =>
      (ContractWorkbenchClassificationHub as unknown as {
        setup: (p: Record<string, unknown>, ctx: Record<string, unknown>) => Record<string, unknown>;
      }).setup(props, { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined })
    ) as unknown as {
      showHubTable: Ref<boolean>;
      outsideRows: Ref<Array<{ projectId: string }>>;
      upwardRows: Ref<Array<{ projectId: string }>>;
      scopedOwnerContracts: Ref<Array<{ projectId: string }>>;
      sortedAllCategoryRows: Ref<Array<{ categoryKey: string; projectId: string }>>;
      upwardKnownAmountText: Ref<string>;
      ownerEffectiveTotalText: Ref<string>;
      totalVisibleCount: Ref<number>;
    };

    for (const hook of mountedHooks) await hook();
    await flush();

    // 1) All 3 APIs called with selectedProjectId = "proj-1"
    expect(mocks.listExternalContractApplications).toHaveBeenCalledWith({ projectId: "proj-1" });
    expect(mocks.fetchContractRelationshipLedger).toHaveBeenCalledWith({
      section: "contracts",
      projectId: "proj-1"
    });
    expect(mocks.fetchVisibleOwnerContractsLedger).toHaveBeenCalledWith("proj-1");

    // 2) Top cards & rows strictly scoped to proj-1 (ignoring proj-2 rows even if mock returned unfiltered)
    expect(vm.outsideRows.value.map((r) => r.projectId)).toEqual(["proj-1"]);
    expect(vm.upwardRows.value.map((r) => r.projectId)).toEqual(["proj-1"]);
    expect(vm.scopedOwnerContracts.value.map((r) => r.projectId)).toEqual(["proj-1"]);
    expect(vm.upwardKnownAmountText.value).toBe("¥8,000.00");
    expect(vm.ownerEffectiveTotalText.value).toBe("¥60,000.00");
    expect(vm.totalVisibleCount.value).toBe(4);

    // 3) Under 'all', hub table is visible and includes all 4 categories for proj-1
    expect(vm.showHubTable.value).toBe(true);
    expect(vm.sortedAllCategoryRows.value.map((r) => r.categoryKey).sort()).toEqual([
      "inside",
      "outside",
      "owner",
      "upward"
    ]);
    expect(vm.sortedAllCategoryRows.value.every((r) => r.projectId === "proj-1")).toBe(true);

    // 4) Switching selectedProjectId triggers reload with the new projectId
    props.selectedProjectId = "proj-2";
    await flush();
    expect(mocks.listExternalContractApplications).toHaveBeenLastCalledWith({ projectId: "proj-2" });
    expect(mocks.fetchVisibleOwnerContractsLedger).toHaveBeenLastCalledWith("proj-2");

    // 5) Self-operated project hides outside & upward categories even under 'all'
    props.selectedProjectId = "proj-1";
    props.isSelectedProjectSelfOperated = true;
    await flush();
    expect(vm.outsideRows.value).toHaveLength(0);
    expect(vm.upwardRows.value).toHaveLength(0);
    expect(vm.totalVisibleCount.value).toBe(2);
    expect(vm.sortedAllCategoryRows.value.map((r) => r.categoryKey).sort()).toEqual([
      "inside",
      "owner"
    ]);

    scope.stop();
  });

  it("merges pending inside lifecycle contracts into first-screen 'all' view with post-approval status and action copy", async () => {
    mocks.listExternalContractApplications.mockResolvedValue([]);
    mocks.fetchContractRelationshipLedger.mockResolvedValue({ rows: [], totals: [] });
    mocks.fetchVisibleOwnerContractsLedger.mockResolvedValue({
      summary: { totalCount: 0, effectiveCount: 0, pendingConfirmCount: 0, effectiveFixedTotalCents: "0" },
      contracts: []
    });

    const props = reactive({
      selectedCategory: "all" as const,
      insideCount: 1,
      insideLifecycleRows: [
        {
          id: "CHYB-2026-其-004",
          contractId: "contract-004",
          projectId: "proj-1",
          contractNo: "CHYB-2026-其-004",
          name: "草海西片区材料合同",
          project: "草海西片区",
          signingParty: "我方公司",
          counterparty: "供应商甲",
          initiatorName: "段红霞",
          amount: "¥50,000.00",
          version: "原合同",
          status: "seal_approved_pending_archive",
          currentNode: "待上传归档",
          nodeTone: "warning" as const,
          ownerDepartment: "合同部",
          pendingOwner: "段红霞",
          stalledFor: "1 天",
          returnReason: "",
          nextAction: "上传双方签章原件",
          createdAt: "2026-12-25T00:00:00.000Z",
          updatedAt: "2026-12-25T00:00:00.000Z"
        }
      ],
      canManageContracts: true,
      selectedProjectId: "proj-1",
      isSelectedProjectSelfOperated: false
    });
    const scope = effectScope();
    const vm = scope.run(() =>
      (ContractWorkbenchClassificationHub as unknown as {
        setup: (p: Record<string, unknown>, ctx: Record<string, unknown>) => Record<string, unknown>;
      }).setup(props, { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined })
    ) as unknown as {
      sortedAllCategoryRows: Ref<Array<{
        categoryKey: string;
        reference: string;
        statusLabel: string;
        detailActionLabel: string;
        detailPath: string;
      }>>;
    };

    for (const hook of mountedHooks) await hook();
    await flush();

    expect(vm.sortedAllCategoryRows.value).toHaveLength(1);
    expect(vm.sortedAllCategoryRows.value[0]).toMatchObject({
      categoryKey: "inside",
      reference: "CHYB-2026-其-004",
      statusLabel: "待上传双签件",
      detailActionLabel: "去上传双签件",
      detailPath: "/合同管理/CHYB-2026-%E5%85%B6-004",
      amountCents: "5000000"
    });

    scope.stop();
  });

  it("routes historical_takeover inside rows to /历史合同接管 with takeoverId and preserves amountCents sorting", async () => {
    mocks.listExternalContractApplications.mockResolvedValue([]);
    mocks.fetchContractRelationshipLedger.mockResolvedValue({ rows: [], totals: [] });
    mocks.fetchVisibleOwnerContractsLedger.mockResolvedValue({
      summary: { totalCount: 0, effectiveCount: 0, pendingConfirmCount: 0, effectiveFixedTotalCents: "0" },
      contracts: []
    });

    const props = reactive({
      selectedCategory: "all" as const,
      insideCount: 1,
      insideLifecycleRows: [
        {
          id: "tk-row-1",
          contractId: "tk-row-1",
          projectId: "proj-1",
          contractNo: "OLD-2025-001",
          name: "历史接管工程合同",
          project: "演示项目",
          signingParty: "我方公司",
          counterparty: "老供应商",
          initiatorName: "合同员",
          amount: "¥120,000.50",
          version: "接管",
          status: "in_approval",
          currentNode: "主管复核",
          nodeTone: "warning" as const,
          ownerDepartment: "合同部",
          pendingOwner: "陈全航",
          stalledFor: "2 天",
          returnReason: "",
          nextAction: "主管复核",
          source: "historical_takeover",
          takeoverId: "tk-99",
          takeoverStatus: "pending_review",
          createdAt: "2026-12-25T00:00:00.000Z",
          updatedAt: "2026-12-25T00:00:00.000Z"
        }
      ],
      canManageContracts: true,
      selectedProjectId: "proj-1",
      isSelectedProjectSelfOperated: false
    });
    const scope = effectScope();
    const vm = scope.run(() =>
      (ContractWorkbenchClassificationHub as unknown as {
        setup: (p: Record<string, unknown>, ctx: Record<string, unknown>) => Record<string, unknown>;
      }).setup(props, { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined })
    ) as unknown as {
      sortedAllCategoryRows: Ref<Array<{
        categoryKey: string;
        detailActionLabel: string;
        detailPath: string;
        amountCents: string | null;
      }>>;
    };

    for (const hook of mountedHooks) await hook();
    await flush();

    expect(vm.sortedAllCategoryRows.value).toHaveLength(1);
    expect(vm.sortedAllCategoryRows.value[0]).toMatchObject({
      categoryKey: "inside",
      detailActionLabel: "主管复核",
      detailPath: "/历史合同接管?projectId=proj-1&takeoverId=tk-99",
      amountCents: "12000050"
    });

    scope.stop();
  });
});
