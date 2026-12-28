import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive, ref, type Component, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import type { TransferApprovalDuty, TransferData, TransferRow } from "../../api/company-transfer.api";

const runtime = vi.hoisted(() => ({
  isMobile: false,
  user: {
    id: "chairman-1",
    name: "董事长",
    globalRoleKeys: ["chairman"],
    roleKeys: ["chairman"]
  },
  fetchCompanyTransfers: vi.fn(),
  fetchCompanyTransfer: vi.fn(),
  fetchRelatedApprovals: vi.fn(),
  unmountCallbacks: [] as Array<() => void>
}));

const mobileFlag = ref(false);
const reactiveRoute = reactive<{ path: string; fullPath: string; query: Record<string, string>; params: Record<string, string> }>({
  path: "/公司互转台账",
  fullPath: "/公司互转台账",
  query: {},
  params: {}
});

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: (cb: () => void) => {
      runtime.unmountCallbacks.push(cb);
    },
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => reactiveRoute,
    useRouter: () => ({
      push: vi.fn(),
      replace: vi.fn(),
      back: vi.fn(),
      options: { history: { state: {} } }
    }),
    onBeforeRouteLeave: () => undefined
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: runtime.user
  })
}));

vi.mock("../../composables/useCompactViewport", () => ({
  useCompactViewport: () => mobileFlag
}));

vi.mock("../../api/company-transfer.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/company-transfer.api")>();
  return {
    ...original,
    fetchCompanyTransfers: (...args: unknown[]) => runtime.fetchCompanyTransfers(...args),
    fetchCompanyTransfer: (...args: unknown[]) => runtime.fetchCompanyTransfer(...args)
  };
});

vi.mock("../../api/approval-progress.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/approval-progress.api")>();
  return {
    ...original,
    fetchRelatedApprovals: (...args: unknown[]) => runtime.fetchRelatedApprovals(...args)
  };
});

import CompanyTransferPage from "./CompanyTransferPage.vue";

function makeTransferRow(id: string, overrides: Partial<TransferRow> = {}): TransferRow {
  return {
    id,
    code: `HZ-${id}`,
    protocolVersion: 2,
    approvalFlow: "v2_parallel",
    approvalDuties: [{ nodeIndex: 1, roleKeys: ["chairman"], requiresSelfPassword: false }],
    approvalActions: [],
    kind: "storage",
    kindLabel: "资金转存",
    sourceCompanyId: "co-1",
    destinationCompanyId: "co-2",
    sourceCompany: "宏盛总公司",
    destinationCompany: "宏盛子公司",
    sourceProjectId: null,
    destinationProjectId: null,
    sourceScope: "公司自有资金",
    destinationScope: "公司自有资金",
    sourceAccountLast4: null,
    destinationAccountLast4: null,
    originalReference: null,
    approvedAt: null,
    approvedByUserId: null,
    amountCents: "500000",
    sentCents: "0",
    receivedCents: "0",
    returnedCents: "0",
    inTransitCents: "0",
    status: "submitted",
    statusLabel: "待财务主管与领导多人审批",
    reason: "公司间资金调剂",
    evidenceFileId: null,
    canApprove: true,
    canWithdraw: false,
    canExecute: false,
    events: [],
    ...overrides
  };
}

function makeTransferData(rows: TransferRow[]): TransferData {
  return {
    canDecide: true,
    canExecute: false,
    canReadEvidence: true,
    legacyOptions: [],
    asOf: "2026-12-28",
    page: 1,
    pageSize: 50,
    total: rows.length,
    rows,
    projects: [],
    companies: [],
    canCreate: true,
    canUseOwnFunds: true,
    originalLoans: [],
    originalProxies: [],
    balances: [],
    notice: ""
  };
}

function makeProgress(
  businessId: string,
  overrides: Partial<ApprovalProgress> = {}
): ApprovalProgress {
  return {
    id: `inst-${businessId}`,
    businessType: "company_transfer",
    businessId,
    title: "公司互转审批",
    businessCode: `HZ-${businessId}`,
    projectName: "公司自有资金",
    applicant: { id: "u-1", name: "财务甲" },
    status: "in_progress",
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T01:00:00.000Z",
    currentNodeIndex: 1,
    currentNodeName: "董事长/总经理审批",
    executionMode: "serial",
    canReturnToPrevious: true,
    nodes: [],
    pendingRecipients: [],
    reminderToken: "tok",
    canRemind: false,
    reminderUnavailableReason: null,
    nextRemindAt: null,
    viewerOnly: false,
    canHandle: true,
    history: [],
    reminders: [],
    ...overrides
  };
}

async function flushAll() {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function setupPage() {
  const pageComponent = CompanyTransferPage as Component & {
    setup?: NonNullable<typeof CompanyTransferPage.setup>;
  };
  const scope = effectScope();
  const vm = scope.run(() =>
    pageComponent.setup!(
      {},
      { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
    )
  ) as unknown as {
    autoShowApprovalProgress: Ref<boolean>;
    autoShowMobileApprovalProgress: Ref<boolean>;
    canReturnToPreviousById: Ref<Record<string, boolean>>;
    canReturnToPreviousForDuty: (row: TransferRow, duty: TransferApprovalDuty) => boolean;
    load: () => Promise<void>;
  };
  return { scope, vm };
}

describe("CompanyTransferPage collapsed canReturnToPrevious resolution", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    vi.clearAllMocks();
    runtime.unmountCallbacks = [];
    mobileFlag.value = false;
    reactiveRoute.query = {};
    Object.defineProperty(globalThis, "window", {
      value: {
        history: { state: {} },
        matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout
      },
      configurable: true,
      writable: true
    });
  });

  it("resolves canReturnToPrevious on collapsed desktop lists (>5 rows) for serial K>=1 while hiding node 0 and legacy parallel flows", async () => {
    const serialK1 = makeTransferRow("serial-k1");
    const serialK0 = makeTransferRow("serial-k0", {
      approvalDuties: [{ nodeIndex: 0, roleKeys: ["finance_director"], requiresSelfPassword: false }]
    });
    const legacyParallel = makeTransferRow("legacy-parallel", {
      protocolVersion: 1,
      approvalFlow: "proxy_repayment_parallel",
      approvalDuties: [{ nodeIndex: 1, roleKeys: ["chairman"], requiresSelfPassword: false }]
    });
    const approvedRow1 = makeTransferRow("approved-1", { status: "approved", canApprove: false, approvalDuties: [] });
    const approvedRow2 = makeTransferRow("approved-2", { status: "approved", canApprove: false, approvalDuties: [] });
    const approvedRow3 = makeTransferRow("approved-3", { status: "approved", canApprove: false, approvalDuties: [] });

    runtime.fetchCompanyTransfers.mockResolvedValue(
      makeTransferData([serialK1, serialK0, legacyParallel, approvedRow1, approvedRow2, approvedRow3])
    );
    runtime.fetchRelatedApprovals.mockImplementation(
      async (input: { businessType?: string; businessId?: string }) => {
        if (input.businessId === "serial-k1") {
          return {
            items: [
              makeProgress("serial-k1", {
                executionMode: "serial",
                currentNodeIndex: 1,
                canReturnToPrevious: true
              })
            ],
            nextCursor: null
          };
        }
        if (input.businessId === "legacy-parallel") {
          return {
            items: [
              makeProgress("legacy-parallel", {
                executionMode: "parallel",
                currentNodeIndex: 1,
                canReturnToPrevious: false
              })
            ],
            nextCursor: null
          };
        }
        return { items: [], nextCursor: null };
      }
    );

    const { scope, vm } = setupPage();
    await flushAll();

    // >5 rows => progress panel is collapsed by default on desktop
    expect(vm.autoShowApprovalProgress.value).toBe(false);

    // Serial K>=1 gets true even while collapsed
    expect(vm.canReturnToPreviousById.value["serial-k1"]).toBe(true);
    expect(vm.canReturnToPreviousForDuty(serialK1, serialK1.approvalDuties![0])).toBe(true);

    // Node 0 is skipped (0 network calls) and hidden
    expect(vm.canReturnToPreviousForDuty(serialK0, serialK0.approvalDuties![0])).toBe(false);

    // Legacy parallel is false and hidden
    expect(vm.canReturnToPreviousById.value["legacy-parallel"]).toBe(false);
    expect(vm.canReturnToPreviousForDuty(legacyParallel, legacyParallel.approvalDuties![0])).toBe(false);

    // Only serial-k1 and legacy-parallel were queried (approved rows & node-0 skipped)
    const queriedIds = runtime.fetchRelatedApprovals.mock.calls.map(
      (call) => (call[0] as { businessId?: string }).businessId
    );
    expect(queriedIds).toEqual(["serial-k1", "legacy-parallel"]);
    scope.stop();
  });

  it("resolves canReturnToPrevious on collapsed mobile list even for a single serial K>=1 row", async () => {
    mobileFlag.value = true;
    const serialK1 = makeTransferRow("mobile-k1");
    runtime.fetchCompanyTransfers.mockResolvedValue(makeTransferData([serialK1]));
    runtime.fetchRelatedApprovals.mockResolvedValue({
      items: [
        makeProgress("mobile-k1", {
          executionMode: "serial",
          currentNodeIndex: 1,
          canReturnToPrevious: true
        })
      ],
      nextCursor: null
    });

    const { scope, vm } = setupPage();
    await flushAll();

    expect(vm.autoShowMobileApprovalProgress.value).toBe(false);
    expect(vm.canReturnToPreviousById.value["mobile-k1"]).toBe(true);
    expect(vm.canReturnToPreviousForDuty(serialK1, serialK1.approvalDuties![0])).toBe(true);
    scope.stop();
  });

  it("bounds concurrency to 4, handles fetch errors safely, and ignores stale responses after unmount", async () => {
    mobileFlag.value = true;
    const rows = Array.from({ length: 8 }, (_, idx) => makeTransferRow(`batch-${idx + 1}`));
    runtime.fetchCompanyTransfers.mockResolvedValue(makeTransferData(rows));

    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];

    runtime.fetchRelatedApprovals.mockImplementation(
      (input: { businessId?: string }) =>
        new Promise((resolve, reject) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          resolvers.push(() => {
            inFlight -= 1;
            if (input.businessId === "batch-2") {
              reject(new Error("network error"));
              return;
            }
            resolve({
              items: [makeProgress(input.businessId!, { canReturnToPrevious: true })],
              nextCursor: null
            });
          });
        })
    );

    const { scope, vm } = setupPage();
    await flushAll();

    // First wave must be capped at concurrency 4
    expect(maxInFlight).toBe(4);
    expect(resolvers).toHaveLength(4);

    // Resolve first 4 (including failing batch-2) -> triggers next 4
    resolvers.splice(0, 4).forEach((fn) => fn());
    await flushAll();

    expect(maxInFlight).toBe(4);
    expect(vm.canReturnToPreviousById.value["batch-1"]).toBe(true);
    expect(vm.canReturnToPreviousById.value["batch-2"]).toBe(false);

    // Simulate unmount before remaining 4 resolve -> stale responses must be ignored
    runtime.unmountCallbacks.forEach((cb) => cb());
    resolvers.splice(0).forEach((fn) => fn());
    await flushAll();

    expect(vm.canReturnToPreviousById.value["batch-5"]).toBeUndefined();
    scope.stop();
  });
});
